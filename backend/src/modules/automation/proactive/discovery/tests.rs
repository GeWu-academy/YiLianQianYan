use super::*;
use crate::db::MessageRow;
use rusqlite::params;
const NOW: i64 = 1_800_000_000_000;
fn sample() -> Database {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    db.conn().execute_batch("INSERT INTO workspaces(id,name,status,created_at,updated_at) VALUES
       ('w1','团队甲','active',1,1),('w2','团队乙','active',1,1),('old','归档','archived',1,1);
       INSERT INTO conversations(id,title,created_at,updated_at) VALUES('a','项目',1,1),('b','维护',1,1),('c','设计',1,1),
       ('archived','归档',1,1),('personal','小涟主动跟进 · 旧任务',1,1),('proactive-renamed','改过名了',1,1);
       INSERT INTO settings(key,value) VALUES('conversation_workspace:a','w1'),('conversation_workspace:b','w1'),
       ('conversation_workspace:c','w2'),('conversation_workspace:archived','old');").unwrap();
    db
}
fn input(db: &Database, chat: &str, text: &str) {
    db.add_message(&MessageRow {
        id: uuid::Uuid::new_v4().to_string(),
        conversation_id: chat.into(),
        role: "user".into(),
        content: text.into(),
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
        created_at: NOW - 1,
    })
    .unwrap();
}
fn collect(db: &Database, sources: &[&str]) -> Vec<Finding> {
    let kinds = sources.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    scan(db, NOW, &kinds).unwrap()
}

#[test]
fn repeat_feedback_updates_one_goal_in_same_workspace_only() {
    let db = sample();
    input(&db, "a", "图标拖动卡顿");
    let first = collect(&db, &["conversation"]);
    assert_eq!(first.len(), 1);
    input(&db, "b", "拖拽图标时拖影卡顿");
    input(&db, "c", "图标拖动卡顿");
    let next = collect(&db, &["conversation"]);
    assert_eq!(next.len(), 2);
    assert_eq!(next[0].key, first[0].key);
    assert_ne!(next[0].key, next[1].key);
    assert_ne!(next[0].fingerprint, first[0].fingerprint);
    assert!(next[0]
        .route
        .as_deref()
        .unwrap()
        .starts_with("/chat/b?message="));
    assert!(next[0].priority >= 70);
    assert_eq!(
        next[0].fingerprint,
        collect(&db, &["conversation"])[0].fingerprint
    );
    input(&db, "b", "已经解决了");
    let last = collect(&db, &["conversation"]);
    assert_eq!(last.len(), 1);
    assert_eq!(last[0].workspace_id.as_deref(), Some("w2"));
}

#[test]
fn limits_to_enabled_sources_and_ignores_own_messages_and_private_text() {
    let db = sample();
    for id in ["proactive-renamed", "personal", "archived"] {
        input(&db, id, "明天提醒我开会");
    }
    input(&db, "b", "明天提醒我更新密码");
    input(&db, "a", "不要提醒我提交报告");
    input(&db, "a", "帮我留意正式版本更新");
    assert!(collect(&db, &[]).is_empty());
    assert!(collect(&db, &["conversation"]).is_empty());
    let rows = collect(&db, &["research"]);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].kind, "research");
    assert!(scan(&db, NOW + 31 * DAY, &["research".into()])
        .unwrap()
        .is_empty());
}

#[test]
fn tools_use_only_metadata_and_latest_failures() {
    let db = sample();
    let record = |chat: &str, call: &str, at: i64, state: &str| {
        db.conn().execute("INSERT INTO conversation_execution_records(conversation_id,tool_call_id,name,execution_status,sequence,created_at,updated_at,result)
         VALUES(?1,?2,'ai_search',?3,?4,?4,?4,'机密示例')",params![chat,call,state,at]).unwrap();
    };
    record("a", "1", NOW - 3 * DAY, "succeeded");
    record("b", "2", NOW - 2 * DAY, "succeeded");
    record("a", "3", NOW - DAY, "succeeded");
    record("b", "4", NOW - 10, "failed");
    let actions = collect(&db, &["review", "habit"]);
    assert_eq!(actions.len(), 2);
    assert_eq!(actions[0].kind, "review");
    assert_eq!(actions[1].kind, "habit");
    assert!(!actions.iter().any(|r| r.evidence.contains("机密")));
    record("b", "5", NOW - 2, "succeeded");
    assert!(collect(&db, &["review"]).is_empty());
}

#[test]
fn project_checks_pending_only_and_files_preferences_honor_permissions() {
    let db = sample();
    db.conn().execute("INSERT INTO tasks(id,workspace_id,title,status,priority,created_at,updated_at) VALUES('job','w1','试点','waiting_user','normal',?1,?1)",[NOW]).unwrap();
    assert_eq!(collect(&db, &["project"]).len(), 1);
    db.conn()
        .execute("UPDATE tasks SET status='completed' WHERE id='job'", [])
        .unwrap();
    assert!(collect(&db, &["project"]).is_empty());
    for id in ["x", "y"] {
        db.conn().execute("INSERT INTO knowledge_documents(id,resource_id,name,mime_type,hash,size,char_count,text_content,created_at)
           VALUES(?1,?1,?1||'.pdf','application/pdf',?1,1,1,'文',?2)",params![id,NOW]).unwrap();
    }
    db.create_memory(&crate::db::CreateMemoryRequest {
        content: "我对交互设计感兴趣".into(),
        category: "preference".into(),
        source: "auto".into(),
        source_conversation_id: None,
        metadata: None,
    })
    .unwrap();
    assert_eq!(collect(&db, &["files", "interest"]).len(), 2);
    db.conn()
        .execute(
            "UPDATE local_onboarding SET profile=?1",
            [r#"{"permissions":{"memory":false,"files":false}}"#],
        )
        .unwrap();
    assert!(collect(&db, &["files", "interest"]).is_empty());
}
