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

// The only endpoints in these fixtures are local, ephemeral test servers.
// Truncation returns plausible nonempty data to catch partial-result leaks.
const PARTIAL: &str = "WRONG-91";
const PRIVATE: &str = "INTERNAL-56";
const VERIFIED: &str = "仓储标识 QX-74";

#[derive(Default)]
struct Trace {
    vision: Vec<Value>,
    chat: Vec<Value>,
    saves: usize,
}

#[tokio::test]
async fn truncated_vision_retries_before_memory() {
    run_case(true, false).await;
}

#[tokio::test]
async fn repeated_truncation_cannot_reach_memory() {
    run_case(false, false).await;
}

#[tokio::test]
async fn normal_stop_with_a_missing_goal_requires_reinspection() {
    run_case(true, true).await;
}

fn respond(
    req: Value,
    trace: &mut Trace,
    recover: bool,
    semantic: bool,
) -> axum::response::Response {
    if req["model"] == "fixture-vision" {
        trace.vision.push(req);
        let result = if semantic {
            let first = trace.vision.len() == 1;
            let prompt = trace.vision.last().unwrap()["messages"][0]["content"][0]["text"]
                .as_str()
                .unwrap();
            assert!(prompt.contains("仓储标识") && prompt.contains("goal-check"));
            if !first {
                assert!(prompt.contains("遗漏") && !prompt.contains(PARTIAL))
            }
            let report = json!({"items":[{"target":"仓储标识","state":if first{"missing"}else{"covered"},"evidence":if first{""}else{"QX-74"}}]});
            let text = if first { PARTIAL } else { VERIFIED };
            json!({"finish_reason":"stop","message":{"content":format!("{text}\n<!--goal-check {report}-->")}})
        } else if !recover || trace.vision.len() == 1 {
            json!({"finish_reason":"length","message":{"role":"assistant",
                "reasoning_content":PRIVATE,"content":format!("仓储标识 {PARTIAL}")}})
        } else {
            json!({"finish_reason":"stop","message":{"role":"assistant",
            "reasoning_content":PRIVATE,"content":[
                {"type":"text","text":"仓储标识 "},
                {"type":"text","text":"QX-74"}
            ]}})
        };
        return Json(json!({"choices":[result]})).into_response();
    }
    trace.chat.push(req);
    let req = trace.chat.last().unwrap();
    let tool = |name: &str| {
        req["messages"]
            .as_array()?
            .iter()
            .rev()
            .find(|m| m["role"] == "tool" && m["name"] == name)?["content"]
            .as_str()
    };
    let can_save = req["tools"]
        .as_array()
        .is_some_and(|tools| tools.iter().any(|t| t["function"]["name"] == "save_memory"));
    let (delta, finish) = if let Some(text) =
        tool("vision_analysis").filter(|_| can_save && tool("save_memory").is_none())
    {
        // Feed the actual tool output forward. The chat fixture cannot
        // independently supply the expected identifier to the memory tool.
        trace.saves += 1;
        let content = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let arguments = json!({"category":"fact","scope":"profile","content":content});
        (
            json!({"tool_calls":[{"index":0,"id":"local-memory","type":"function",
               "function":{"name":"save_memory","arguments":arguments.to_string()}}]}),
            "tool_calls",
        )
    } else {
        (json!({"content":"已完成"}), "stop")
    };
    let data = json!({"id":"fixture","choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
    (
        [("content-type", "text/event-stream")],
        format!("data: {data}\n\ndata: [DONE]\n\n"),
    )
        .into_response()
}

async fn run_case(recover: bool, semantic: bool) {
    let dir = std::env::temp_dir().join(format!("yilian-vision-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let seen = Arc::new(Mutex::new(Trace::default()));
    let log = seen.clone();
    let llm = Router::new().route(
        "/chat/completions",
        post(move |Json(req): Json<Value>| {
            let log = log.clone();
            async move { respond(req, &mut log.lock().unwrap(), recover, semantic) }
        }),
    );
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
            parameters: json!({"vision_attempts":2}),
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
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap()
        .post(chat)
        .header(CONTROL_SESSION_HEADER, token)
        .json(
            &json!({"conversation_id":conv,"message":if semantic{"记住图片里的仓储标识"}else{"你把这些东西记下来"},"resource_ids":[img.id]}),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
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

    let trace = seen.lock().unwrap();
    assert_eq!(trace.vision.len(), 2, "only one retry was authorized");
    let budget = |req: &Value| {
        req["max_tokens"]
            .as_u64()
            .or_else(|| req["max_completion_tokens"].as_u64())
            .unwrap()
    };
    assert!(budget(&trace.vision[1]) > budget(&trace.vision[0]));
    let first = &trace.vision[0]["messages"][0]["content"][1]["image_url"]["url"];
    assert!(first
        .as_str()
        .unwrap()
        .starts_with("data:image/png;base64,"));
    assert_eq!(
        first,
        &trace.vision[1]["messages"][0]["content"][1]["image_url"]["url"]
    );
    for marker in [PARTIAL, PRIVATE] {
        assert!(!out.contains(marker));
        assert!(!trace
            .chat
            .iter()
            .any(|request| request.to_string().contains(marker)));
    }
    if recover {
        assert_eq!(trace.saves, 1);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].content, VERIFIED);
        assert_eq!(
            rows[0].source_conversation_id.as_deref(),
            Some(conv.as_str())
        );
    } else {
        assert_eq!(trace.saves, 0);
        assert!(rows.is_empty());
        assert!(out.contains("识图未成功"));
    }
}
