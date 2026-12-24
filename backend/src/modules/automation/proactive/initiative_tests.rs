use super::*;
use serde_json::json;

async fn run(server: &Arc<AppServer>, cmd: serde_json::Value) -> State {
    change(server, serde_json::from_value(cmd).unwrap())
        .await
        .unwrap()
}

async fn ready() -> Arc<AppServer> {
    let (_, server) = tests::fixture();
    let settings = Settings {
        enabled: true,
        tone: "companion".into(),
        quiet_start: 0,
        quiet_end: 0,
        ..Settings::default()
    };
    run(&server, json!({"action":"configure", "settings":settings})).await;
    server
}

#[tokio::test]
async fn personal_invitation_is_local_opt_in_once_a_day_and_never_a_user_turn() {
    let server = ready().await;
    let mut s = State::read(&server).unwrap();
    s.activity = "quiet".into();
    assert!(initiative::choose(&s, now()).is_none());
    s.activity = "busy".into();
    assert!(initiative::choose(&s, now()).is_some());
    s.settings.dialogue = false;
    assert!(initiative::choose(&s, now()).is_none());
    s.settings.dialogue = true;
    s.settings.tone = "balanced".into();
    assert!(initiative::choose(&s, now()).is_none());
    let entry = run(&server, json!({"action":"check_in"})).await;
    if entry.activity == "quiet" {
        return;
    }
    let note = entry.invitation.unwrap();
    assert!(note.goal_id.is_none());
    assert!(server.db.list_conversations().unwrap().is_empty());
    let response = run(&server, json!({"action":"join","note":note.question})).await;
    let thread = response.invitation.unwrap().conversation_id.unwrap();
    let rows = server.db.get_conversation(&thread).unwrap().messages;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].role, "assistant");
    assert!(rows[0].content.contains(&note.question));
    let mut s = State::read(&server).unwrap();
    s.activity = "busy".into();
    assert!(initiative::choose(&s, now() + 4_000_000).is_none());
    assert_eq!(s.used_today, 0);
}

#[tokio::test]
async fn later_survives_reload_and_mute_stop_and_corrections_affect_openings() {
    let server = ready().await;
    let item = run(&server, json!({"action":"create","title":"准备项目答辩"})).await;
    let id = &item.goals[0].id;
    let mut state = State::read(&server).unwrap();
    state.activity = "busy".into();
    let note = initiative::choose(&state, now()).unwrap();
    assert_eq!(note.goal_id.as_ref(), Some(id));
    assert!(note.question.contains("开场"));
    run(&server, json!({"action":"later","id":id})).await;
    let t = now();
    worker::tick(&server, t, Some("idle")).await.unwrap();
    let mut s = State::read(&server).unwrap();
    assert!(s.goals[0].conversation_id.is_none());
    s.activity = "busy".into();
    assert!(initiative::choose(&s, t).is_none());
    assert_eq!(
        initiative::choose(&s, t + 3_600_001)
            .unwrap()
            .goal_id
            .as_ref(),
        Some(id)
    );
    run(&server, json!({"action":"mute","id":id})).await;
    let mut s = State::read(&server).unwrap();
    s.activity = "busy".into();
    assert!(initiative::choose(&s, t + 3_600_001)
        .unwrap()
        .goal_id
        .is_none());
    run(&server, json!({"action":"stop","id":id})).await;
    worker::tick(&server, t + 3_600_001, Some("idle"))
        .await
        .unwrap();
    assert!(server.db.list_conversations().unwrap().is_empty());
}

#[tokio::test]
async fn explicit_research_is_revalidated_after_busy_scan_and_user_reply_ends_prompt() {
    let server = ready().await;
    let input = server.db.create_conversation("讨论").unwrap();
    let t = now();
    let mut row = crate::db::MessageRow {
        id: id(),
        conversation_id: input.id,
        role: "user".into(),
        content: "持续关注桌面编辑器正式版本发布".into(),
        created_at: t,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
    };
    server.db.add_message(&row).unwrap();
    worker::tick(&server, t + 2, Some("busy")).await.unwrap();
    worker::tick(&server, t + 1000, Some("idle")).await.unwrap();
    let mut s = State::read(&server).unwrap();
    let goal = &s.goals[0];
    assert_eq!(goal.finding.kind, "research");
    let chat = goal.conversation_id.clone().unwrap();
    let thread = server.db.get_conversation(&chat).unwrap();
    assert!(thread.messages[0].content.contains("发布"));
    assert!(thread.messages[0].content.ends_with('？'));
    row.id = id();
    row.conversation_id = chat;
    row.created_at = t + 1500;
    row.content = "我想看看当前设备是否支持".into();
    server.db.add_message(&row).unwrap();
    initiative::acknowledge_replies(&server, &mut s).unwrap();
    assert!(s.goals[0].joined);
}
