//! Deterministic model protocol against the real chat API and local tools.
//! No user settings, production secrets, or external endpoint are required.
use axum::{routing::post, Json, Router};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use yilian_backend::{
    api::build_router,
    integrations::secret::InMemorySecretStore,
    safety::{ControlSession, CONTROL_SESSION_HEADER},
    AppServer,
};

#[tokio::test]
async fn late_read_and_new_delivery_can_be_planned_without_replaying_the_first_read() {
    let root = std::env::temp_dir().join(format!("yilian-steps-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.txt"), "reference: appendix.txt").unwrap();
    std::fs::write(root.join("appendix.txt"), "R17").unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let capture = seen.clone();
    let mock=Router::new().route("/chat/completions",post(move|Json(body):Json<Value>| {
        let capture=capture.clone();
        async move{
            let mut trace=capture.lock().unwrap();
            let index=trace.len();
            trace.push(body);
            let call=match index {
                0=>Some(("plan_steps",json!({"goal":"source.txt","steps":[
                    {"tool":"read_file","purpose":"核对资料来源","target":"source.txt"},
                    {"tool":"write_file","purpose":"落盘","target":"result.txt"}
                ]}))),
                1=>Some(("read_file",json!({"path":"source.txt"}))),
                2=>Some(("plan_steps",json!({"goal":"附件","steps":[
                    {"tool":"read_file","purpose":"读取来源指向的补充材料"},
                    {"tool":"create_document","purpose":"提供可下载的文档"}
                ]}))),
                3=>None, // A premature final reply must not terminate this turn.
                4=>Some(("read_file",json!({"path":"appendix.txt"}))),
                5=>Some(("create_document",json!({"format":"docx","title":"索引","content":"关联编号 R17"}))),
                6=>Some(("write_file",json!({"path":"result.txt","content":"R17"}))),
                _=>None,
            };
            let (delta,reason)=if let Some((name,args))=call{
                (json!({"tool_calls":[{"id":format!("item-{index}"),"index":0,"type":"function","function":{"name":name,"arguments":args.to_string()}}]}),"tool_calls")
            }else{(json!({"content":"已完成"}),"stop")};
            ([("content-type","text/event-stream")],format!("data: {}\n\ndata: [DONE]\n\n",json!({"id":"fixture","choices":[{"index":0,"delta":delta,"finish_reason":reason}]})))
        }
    }));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let provider = tokio::spawn(async move { axum::serve(l, mock).await.unwrap() });
    let token = uuid::Uuid::new_v4().to_string();
    let server = Arc::new(
        AppServer::new_with_control_session_and_store(
            &root.join("local.db"),
            root.to_str().unwrap(),
            ControlSession::new(token.clone()).unwrap(),
            Arc::new(InMemorySecretStore::new()),
        )
        .unwrap(),
    );
    {
        let mut cfg = server.config.write();
        cfg.model.base_url = url;
        cfg.model.api_key = "fixture".into();
        cfg.model.api_key_env.clear();
    }
    let cid = server.db.create_conversation("offline").unwrap().id;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let chat = format!("http://{}/api/chat", l.local_addr().unwrap());
    let app = build_router(server.clone());
    let http = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let response=reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(30)).build().unwrap()
        .post(chat).header(CONTROL_SESSION_HEADER,token)
        .json(&json!({"conversation_id":cid,"workspace_mode":"work","message":"沿着 source.txt 的线索核对编号，将编号写入 result.txt，另附一份可下载的附件。"}))
        .send().await.unwrap().error_for_status().unwrap().text().await.unwrap();
    http.abort();
    provider.abort();
    let trace = seen.lock().unwrap();
    let offered = |i: usize, name: &str| {
        trace[i]["tools"]
            .as_array()
            .is_some_and(|a| a.iter().any(|t| t["function"]["name"] == name))
    };
    assert!(
        trace.len() >= 7,
        "{} stages: {}",
        trace.len(),
        response
            .chars()
            .rev()
            .take(460)
            .collect::<String>()
            .chars()
            .rev()
            .collect::<String>()
    );
    assert!(offered(0, "plan_steps"));
    assert!(!offered(0, "create_document"));
    assert!(!offered(1, "write_file"));
    assert!(offered(5, "create_document"));
    assert!(offered(6, "write_file"));
    assert_eq!(
        std::fs::read_to_string(root.join("result.txt")).unwrap(),
        "R17"
    );
    let outputs = server.db.conversation_outputs(&cid).unwrap();
    assert_eq!(outputs.len(), 1);
    assert_eq!(outputs[0].status, "ready");
    let count:i64=server.db.conn().query_row("SELECT count(*) FROM messages WHERE conversation_id=? AND role='tool' AND tool_name='read_file'",[&cid],|r|r.get(0)).unwrap();
    assert_eq!(count, 2);
}
