use axum::{response::IntoResponse, routing::post, Json, Router};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use yilian_backend::{
    api::build_router,
    db::{
        basic_services::BasicServiceInput, model_pools::ProviderAccount, MemoryQuery,
        ResourceTarget,
    },
    integrations::secret::{InMemorySecretStore, SecretRef, SecretStore},
    safety::{ControlSession, CONTROL_SESSION_HEADER},
    AppServer,
};
// Both providers bind to loopback. Use synthetic bytes and an in-memory
// credential store so no desktop account, real image or paid model is used.
#[tokio::test]
async fn image_then_memory_offline() {
    image_memory_case(false).await;
}
#[tokio::test]
async fn failed_vision_cannot_create_a_memory() {
    image_memory_case(true).await;
}

async fn image_memory_case(reject: bool) {
    let dir = std::env::temp_dir().join(format!("yilian-local-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = seen.clone();
    let llm=Router::new().route("/chat/completions",post(move |Json(req):Json<Value>|{
        let log=log.clone();
        async move{
            if req["model"]=="fixture-vision"{
                assert!(req["messages"][0]["content"][1]["image_url"]["url"].as_str().unwrap().starts_with("data:image/png;base64,"));
                log.lock().unwrap().push("image".into());
                if reject {return (axum::http::StatusCode::PAYMENT_REQUIRED, Json(json!({"error":{"message":"offline fixture refused"}}))).into_response()}
                return Json(json!({"choices":[{"message":{"content":"展品架编号 LA-27"}}]})).into_response()
            }
            let msgs=req["messages"].as_array().unwrap();
            let has=|name:&str|msgs.iter().any(|m|m["role"]=="tool"&&m["name"]==name);
            let tools=req["tools"].as_array().cloned().unwrap_or_default();
            let write=tools.iter().any(|t|t["function"]["name"]=="save_memory");
            let (delta,finish)=if has("vision_analysis") && write && !has("save_memory"){
                assert!(msgs.iter().any(|m|m["role"]=="tool" && m["content"].as_str().unwrap_or("").contains("LA-27")));
                log.lock().unwrap().push("save".into());
                (json!({"tool_calls":[{"index":0,"id":"local-memory","type":"function","function":{"name":"save_memory","arguments":json!({"category":"fact","scope":"profile","content":"展品架编号 LA-27"}).to_string()}}]}),"tool_calls")
            }else{
                log.lock().unwrap().push("answer".into());
                (json!({"content":"已完成"}),"stop")
            };
            ([("content-type","text/event-stream")],format!("data: {}\n\ndata: [DONE]\n\n",json!({"id":"fixture","choices":[{"index":0,"delta":delta,"finish_reason":finish}]}))).into_response()
        }
    }));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let mock = tokio::spawn(async move { axum::serve(l, llm).await.unwrap() });
    let store = Arc::new(InMemorySecretStore::new());
    store
        .put(
            &SecretRef::new("llm.vision"),
            secrecy::SecretString::from("fixture"),
        )
        .await
        .unwrap();
    let token = "x".repeat(64);
    let server = Arc::new(
        AppServer::new_with_control_session_and_store(
            &dir.join("local.db"),
            dir.to_str().unwrap(),
            ControlSession::new(token.clone()).unwrap(),
            store,
        )
        .unwrap(),
    );
    {
        let mut cfg = server.config.write();
        cfg.model.base_url = url.clone();
        cfg.model.api_key = "fixture".into();
        cfg.model.api_key_env.clear();
    }
    let db = &server.db;
    db.save_provider_account(&ProviderAccount {
        id: "fixture".into(),
        provider_id: "fixture".into(),
        label: "fixture".into(),
        base_url: url,
        credential_id: Some("llm.vision".into()),
        profile_ids: vec![],
    })
    .unwrap();
    db.save_basic_service_profile(
        "localvision",
        BasicServiceInput {
            label: "fixture".into(),
            provider_account_id: "fixture".into(),
            service_kind: "vision".into(),
            model: "fixture-vision".into(),
            adapter: "openai".into(),
            parameters: json!({}),
            expected_revision: None,
        },
    )
    .unwrap();
    db.set_basic_service_default("vision", "localvision")
        .unwrap();
    let conv = db.create_conversation("offline").unwrap().id;
    let mut buf = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(3, 3)
        .write_to(&mut buf, image::ImageFormat::Png)
        .unwrap();
    let img = server
        .resource_service
        .ingest("image.png", "image/png", buf.get_ref(), json!({}))
        .unwrap();
    db.bind_resources(
        &ResourceTarget::Conversation {
            conversation_id: conv.clone(),
        },
        &[img.id.clone()],
    )
    .unwrap();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let chat = format!("http://{}/api/chat", l.local_addr().unwrap());
    let app = build_router(server.clone());
    let http = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let out = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap()
        .post(chat)
        .header(CONTROL_SESSION_HEADER, token)
        .json(
            &json!({"conversation_id":conv,"message":"你把这些东西记下来","resource_ids":[img.id]}),
        )
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    http.abort();
    mock.abort();
    assert!(!out.contains("当前只有文字能力"));
    let rows = db
        .list_memories(&MemoryQuery {
            category: None,
            source: None,
            q: None,
            limit: None,
            offset: None,
        })
        .unwrap();
    println!(
        "received stages {:?}, memory rows {}",
        seen.lock().unwrap(),
        rows.len()
    );
    if reject {
        assert!(rows.is_empty());
        assert!(out.contains("识图未成功"));
        assert!(!seen.lock().unwrap().iter().any(|v| v == "save"));
        return;
    }
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].content, "展品架编号 LA-27");
    assert_eq!(
        rows[0].source_conversation_id.as_deref(),
        Some(conv.as_str())
    );
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|x| *x == "image")
            .count(),
        1
    );
}
