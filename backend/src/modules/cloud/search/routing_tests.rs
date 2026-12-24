use super::*;
use crate::integrations::secret::InMemorySecretStore;
use axum::{
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};

#[test]
fn pool_preserves_order_reselects_and_forgets_cleared_providers() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let save = |p: &str, s: bool, auto| {
        SearchPool::save(
            &db,
            p,
            &format!("https://{p}.example"),
            s.then(|| SecretRef::new(format!("search.{p}"))).as_ref(),
            auto,
        )
        .unwrap()
    };
    let order = || {
        SearchPool::load(&db)
            .unwrap()
            .enabled()
            .targets
            .into_iter()
            .map(|t| t.provider)
            .collect::<Vec<_>>()
    };
    assert_eq!(order(), ["anysearch"]);
    save("brave", true, None);
    save("tavily", true, None);
    save("bocha", true, None);
    assert_eq!(order(), ["bocha", "tavily", "brave"]);
    save("brave", true, Some(false));
    assert_eq!(order(), ["brave"]);
    save("brave", true, Some(true));
    assert_eq!(order(), ["brave", "bocha", "tavily"]);
    save("bocha", false, None);
    save("tavily", true, None);
    assert_eq!(order(), ["tavily", "brave"]);
}

#[tokio::test]
async fn fallback_uses_each_credential_once_stops_at_success_and_handles_exhaustion() {
    let store = Arc::new(InMemorySecretStore::new());
    let first = SecretRef::new("test.provider.one");
    let second = SecretRef::new("test.provider.two");
    for (key, value) in [(&first, "first"), (&second, "second")] {
        store
            .put(key, secrecy::SecretString::from(value))
            .await
            .unwrap();
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let count = hits.clone();
    let app = Router::new()
        .route(
            "/search",
            post(
                |h: HeaderMap, Json(v): Json<serde_json::Value>| async move {
                    assert_eq!(h["authorization"], "Bearer first");
                    let how = v["query"].as_str().unwrap();
                    if how == "timeout" {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                    let code = how.parse::<u16>().unwrap_or(200);
                    let body = match how {
                        "success" => {
                            json!({"results":[{"title":"primary","url":"https://one.example"}]})
                        }
                        "empty" => json!({"results":[]}),
                        _ => json!({}),
                    };
                    (StatusCode::from_u16(code).unwrap(), Json(body))
                },
            ),
        )
        .route(
            "/res/v1/web/search",
            get(move |h: HeaderMap| async move {
                assert_eq!(h["x-subscription-token"], "second");
                assert!(!h.contains_key("authorization"));
                count.fetch_add(1, Ordering::Relaxed);
                Json(json!({"web":{"results":[{"title":"backup","url":"https://two.example"}]}}))
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut pool = SearchPool {
        auto_switch: true,
        targets: vec![
            Target {
                provider: "tavily".into(),
                base_url: base.clone(),
                key: Some(first),
            },
            Target {
                provider: "brave".into(),
                base_url: base,
                key: Some(second),
            },
        ],
    };
    let q = |s: &str| SearchRequest::new(s, 5).unwrap();
    for (i, case) in [
        "401",
        "403",
        "402",
        "429",
        "503",
        "empty",
        "malformed",
        "timeout",
    ]
    .into_iter()
    .enumerate()
    {
        let result = pool
            .run(store.clone(), q(case), Duration::from_millis(700))
            .await
            .unwrap();
        assert_eq!(result.provider, "brave", "{case}");
        assert_eq!(result.attempts, ["tavily", "brave"]);
        assert_eq!(hits.load(Ordering::Relaxed), i + 1);
    }
    assert_eq!(
        pool.search(store.clone(), q("success"))
            .await
            .unwrap()
            .provider,
        "tavily"
    );
    assert_eq!(
        pool.search(store.clone(), q("400")).await.unwrap_err().kind,
        SearchFailureKind::InvalidRequest
    );
    pool.auto_switch = false;
    assert_eq!(
        pool.search(store.clone(), q("402")).await.unwrap_err().kind,
        SearchFailureKind::Quota
    );
    assert_eq!(hits.load(Ordering::Relaxed), 8);
    pool.auto_switch = true;
    pool.targets[1].base_url.push_str("/unavailable");
    assert!(pool.search(store, q("429")).await.is_err());
    server.abort();
}
