use super::*;
use crate::{
    integrations::secret::InMemorySecretStore,
    safety::ControlSession,
    workspace::{Workspace, WorkspaceId},
};
use serde_json::{json, Value};
pub(super) fn fixture() -> (std::path::PathBuf, Arc<AppServer>) {
    let root = std::env::temp_dir().join(format!("proactive-test-{}", id()));
    std::fs::create_dir(&root).unwrap();
    let server = AppServer::new_with_control_session_and_store(
        &root.join("test.db"),
        root.to_str().unwrap(),
        ControlSession::new("proactive-fixture-desktop-control-session-test").unwrap(),
        Arc::new(InMemorySecretStore::new()),
    )
    .unwrap();
    (root, Arc::new(server))
}
async fn run(s: &Arc<AppServer>, value: Value) -> State {
    change(s, serde_json::from_value(value).unwrap())
        .await
        .unwrap()
}
#[tokio::test]
async fn idle_turn_creates_one_thread_respects_quiet_mute_and_stops() {
    let (_dir, s) = fixture();
    run(&s, json!({"action":"resume"})).await;
    let out = run(&s, json!({"action":"create","title":"复查拖动时的停顿"})).await;
    let id = &out.goals[0].id;
    let time = now();
    worker::tick(&s, time, Some("quiet")).await.unwrap();
    assert_eq!(snapshot(&s).await.unwrap().used_today, 0);
    run(&s, json!({"action":"mute","id":id})).await;
    worker::tick(&s, time + 10, Some("idle")).await.unwrap();
    let reviewed = snapshot(&s).await.unwrap();
    assert_eq!(reviewed.used_today, 1);
    assert!(reviewed.goals[0].conversation_id.is_none());
    assert!(reviewed.goals[0].review.is_some());
    run(&s, json!({"action":"unmute","id":id})).await;
    worker::tick(&s, time + 60_000, Some("idle")).await.unwrap();
    let g = snapshot(&s).await.unwrap().goals.remove(0);
    let thread = g.conversation_id.unwrap();
    assert_eq!(s.db.get_conversation(&thread).unwrap().messages.len(), 1);
    worker::tick(&s, time + 4_000_000, Some("idle"))
        .await
        .unwrap();
    assert_eq!(s.db.get_conversation(&thread).unwrap().messages.len(), 1);
    run(
        &s,
        json!({"action":"feedback","id":id,"note":"发生在翻页时"}),
    )
    .await;
    run(&s, json!({"action":"pause"})).await;
    worker::tick(&s, time + 5_000_000, Some("idle"))
        .await
        .unwrap();
    assert_eq!(snapshot(&s).await.unwrap().used_today, 1);
    run(&s, json!({"action":"resume"})).await;
    let reviewed = run(&s, json!({"action":"review","id":id})).await;
    assert!(reviewed.goals[0].review.as_ref().unwrap().contains("翻页"));
    run(&s, json!({"action":"done","id":id})).await;
    worker::tick(&s, time + 6_000_000, Some("idle"))
        .await
        .unwrap();
    assert_eq!(snapshot(&s).await.unwrap().goals[0].status, "done");
}
#[tokio::test]
async fn discovered_goal_is_checked_again_before_speaking_and_repeated_scans_merge() {
    let (_dir, s) = fixture();
    let chat = s.db.create_conversation("桌面优化").unwrap();
    let at = now();
    for (i, body) in ["图标拖动卡顿", "拖拽图标时拖影卡顿"].iter().enumerate() {
        s.db.add_message(&crate::db::MessageRow {
            id: id(),
            role: "user".into(),
            content: body.to_string(),
            conversation_id: chat.id.clone(),
            created_at: at + i as i64,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
            tool_result: None,
        })
        .unwrap();
    }
    run(&s, json!({"action":"resume"})).await;
    worker::tick(&s, at + 100, Some("idle")).await.unwrap();
    let first = snapshot(&s).await.unwrap();
    assert_eq!(first.goals.len(), 1);
    assert!(first.goals[0].conversation_id.is_some());
    assert!(first.goals[0]
        .review
        .as_deref()
        .unwrap()
        .contains("画面间隔"));
    let second = run(&s, json!({"action":"scan"})).await;
    assert_eq!(second.events.len(), first.events.len());
    assert_eq!(second.goals.len(), 1);
    let mut candidate = State::read(&s).unwrap();
    candidate.activity = "idle".into();
    candidate.goals[0].status = "tracking".into();
    assert_eq!(worker::pick(&candidate, at + 4_000_000), None);
    candidate
        .present
        .insert(candidate.goals[0].finding.fingerprint.clone());
    assert_eq!(worker::pick(&candidate, at + 4_000_000), Some(0));
    candidate.used_today = candidate.settings.daily_limit;
    assert_eq!(worker::pick(&candidate, at + 4_000_000), None);
}
#[tokio::test]
async fn follow_up_links_only_the_selected_message_in_its_own_space() {
    let (_root, server) = fixture();
    let chat = server.db.create_conversation("草稿讨论").unwrap();
    let other = server.db.create_conversation("其他会话").unwrap();
    let message_id = id();
    server
        .db
        .add_message(&crate::db::MessageRow {
            id: message_id.clone(),
            conversation_id: chat.id.clone(),
            role: "assistant".into(),
            content: "原始正文不会作为委托内容保存".into(),
            created_at: now(),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
            tool_result: None,
        })
        .unwrap();
    let make = |c: &str| json!({"action":"create","title":"周五复核报告","source":{"conversation_id":c,"message_id":message_id}});
    let wrong = change(&server, serde_json::from_value(make(&other.id)).unwrap()).await;
    assert!(wrong.is_err());
    let workspace = server.db.ensure_default_workspace(".").unwrap();
    server
        .db
        .set_conversation_workspace(&chat.id, Some(&workspace))
        .unwrap();
    let mismatched = change(&server, serde_json::from_value(make(&chat.id)).unwrap()).await;
    assert!(mismatched.is_err());
    let mut command = make(&chat.id);
    command["workspace_id"] = json!(workspace);
    let saved = run(&server, command).await;
    let goal = &saved.goals[0];
    assert_eq!(
        goal.finding.route,
        Some(format!("/chat/{}?message={message_id}", chat.id))
    );
    assert!(!serde_json::to_string(&saved).unwrap().contains("原始正文"));
    assert!(!saved.settings.enabled);
    assert!(goal.automation_id.is_none());
}

#[tokio::test]
async fn project_delegate_pauses_resumes_and_stops_with_goal() {
    let (root, s) = fixture();
    let ws = Workspace::new(
        WorkspaceId::generate(),
        "项目".into(),
        String::new(),
        Some(root.to_string_lossy().into_owned()),
        1,
    )
    .unwrap();
    s.db.create_workspace(&ws).unwrap();
    run(&s, json!({"action":"resume"})).await;
    let out = run(
        &s,
        json!({"action":"create","workspace_id":ws.id.as_str(),"title":"核对项目交付清单"}),
    )
    .await;
    let id = &out.goals[0].id;
    let active = run(&s, json!({"action":"delegate","id":id})).await;
    let job = active.goals[0].automation_id.as_deref().unwrap();
    let enabled = || s.db.get_automation(job).unwrap().unwrap().enabled;
    assert!(enabled());
    run(&s, json!({"action":"pause"})).await;
    assert!(!enabled());
    run(&s, json!({"action":"resume"})).await;
    assert!(enabled());
    run(&s, json!({"action":"stop","id":id})).await;
    assert!(!enabled());
}

#[tokio::test]
async fn opt_in_review_uses_only_the_configured_model_once_and_no_tools() {
    use crate::integrations::secret::SecretRef;
    use axum::{routing::post, Json, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let (_dir, s) = fixture();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let service=Router::new().route("/chat/completions",post(move|Json(input):Json<Value>|{
        count.fetch_add(1,Ordering::SeqCst);
        assert!(input["tools"].as_array().is_none_or(|tools|tools.is_empty()));
        async {Json(json!({"id":"review","choices":[{"index":0,"message":{"role":"assistant","content":"复查相同输入下的对照结果"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":10,"total_tokens":30}}))}
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let model = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
    let reference = SecretRef::new("proactive.model.fixture");
    s.secret_store
        .put(
            &reference,
            secrecy::SecretString::from("fixture-only".to_owned()),
        )
        .await
        .unwrap();
    {
        let mut config = s.config.write();
        config.model.provider = "openai".into();
        config.model.name = "test-model".into();
        config.model.base_url = format!("http://{address}");
        config.model.api_key_ref = Some(reference);
        config.model.api_key_env.clear();
    }
    let options = Settings {
        enabled: true,
        model_review: true,
        daily_limit: 1,
        ..Settings::default()
    };
    run(&s, json!({"action":"configure","settings":options})).await;
    run(&s, json!({"action":"create","title":"检查报告"})).await;
    let t = now();
    worker::tick(&s, t, Some("busy")).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    worker::tick(&s, t + 1, Some("idle")).await.unwrap();
    assert_eq!(
        snapshot(&s).await.unwrap().goals[0].review.as_deref(),
        Some("复查相同输入下的对照结果")
    );
    run(&s, json!({"action":"create","title":"另一份报告"})).await;
    worker::tick(&s, t + 3600_000, Some("idle")).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    model.abort();
}
