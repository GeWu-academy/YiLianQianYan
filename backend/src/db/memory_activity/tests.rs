use super::*;
use crate::db::CreateMemoryRequest;

fn message(conversation_id: String, content: &str) -> MessageRow {
    MessageRow {
        id: uuid::Uuid::new_v4().to_string(),
        conversation_id,
        role: "user".into(),
        content: content.into(),
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
        created_at: chrono::Utc::now().timestamp_millis(),
    }
}

#[test]
fn journal_records_assistant_reply_once_and_omits_tool_only_messages() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("消息更新").unwrap();
    let mut reply = message(chat.id.clone(), "回复已完成");
    reply.role = "assistant".into();
    db.add_message(&reply).unwrap();
    record_chat_activity(&db.conn(), &reply).unwrap();
    let mut protocol = message(chat.id, "");
    protocol.role = "assistant".into();
    db.add_message(&protocol).unwrap();
    let journal = db.memory_activity(false, 10, 0).unwrap();
    assert_eq!(journal.len(), 1);
    assert_eq!(journal[0].kind, "assistant_message");
    assert_eq!(
        journal[0].source_message_id.as_deref(),
        Some(reply.id.as_str())
    );
    let id = &journal[0].id;
    assert_eq!(db.revise_activity(id, 1, "修订摘录").unwrap(), 2);
    assert_eq!(db.revise_activity(id, 2, "修订摘录").unwrap(), 2);
    assert!(db.revise_activity(id, 1, "过期修订").is_err());
    let history = db.activity_revisions(id).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].content, "修订摘录");
    assert_eq!(history[1].content, "回复已完成");
    let updated = db.memory_activity(false, 10, 0).unwrap();
    assert_eq!(updated.len(), 1);
    assert_eq!(updated[0].revision_times.len(), 2);
    assert_eq!(
        db.get_conversation(&reply.conversation_id)
            .unwrap()
            .messages[0]
            .content,
        "回复已完成"
    );
    db.remove_memory_activity(id).unwrap();
    assert!(db.activity_revisions(id).unwrap().is_empty());
}

#[test]
fn chat_projection_follows_source_lifetime_and_journal_requires_explicit_removal() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("问好").unwrap();
    let greeting = message(chat.id.clone(), "你好");
    db.accept_conversation_turn_with_resources(&greeting, &[])
        .unwrap();
    let recent = db.memory_activity(true, 20, 0).unwrap();
    assert_eq!(recent[0].content.as_deref(), Some("你好"));
    assert_eq!(recent[0].conversation_id.as_deref(), Some(chat.id.as_str()));
    db.delete_conversation(&chat.id).unwrap();
    assert!(db.memory_activity(true, 20, 0).unwrap().is_empty());
    let journal = db.memory_activity(false, 20, 0).unwrap();
    assert_eq!(journal[0].content.as_deref(), Some("你好"));
    assert!(journal[0].source_removed);
    assert!(journal[0].source_message_id.is_none());
    assert!(journal[0].conversation_id.is_none());
    assert!(db.remove_memory_activity(&journal[0].id).unwrap());
    assert!(db.memory_activity(false, 20, 0).unwrap().is_empty());
}

#[test]
fn deleting_chat_preserves_memory_and_marks_its_original_conversation_removed() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("来源").unwrap();
    let memory = db
        .create_memory(&CreateMemoryRequest {
            content: "用户喜欢茶".into(),
            category: "preference".into(),
            source: "manual".into(),
            source_conversation_id: Some(chat.id.clone()),
            metadata: None,
        })
        .unwrap();
    assert!(!db.memory_source_removed(&memory.id).unwrap());
    db.delete_conversation(&chat.id).unwrap();
    assert_eq!(
        db.find_memory(&memory.id).unwrap().unwrap().content,
        "用户喜欢茶"
    );
    assert!(db.memory_source_removed(&memory.id).unwrap());
    let events = db.memory_activity(false, 20, 0).unwrap();
    let created = events
        .iter()
        .find(|event| event.kind == "memory_created")
        .unwrap();
    assert!(created.source_removed);
    assert!(created.conversation_id.is_none());
}

#[test]
fn removing_source_message_hides_links_even_while_the_chat_exists() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("来源").unwrap();
    let source = message(chat.id.clone(), "项目使用坐标系 4490。");
    db.add_message(&source).unwrap();
    db.add_message(&message(chat.id.clone(), "另一条消息"))
        .unwrap();
    let memory = db
        .create_memory(&CreateMemoryRequest {
            content: "项目使用坐标系 4490".into(),
            category: "fact".into(),
            source: "manual".into(),
            source_conversation_id: Some(chat.id.clone()),
            metadata: Some(serde_json::json!({"source_message_id": source.id}).to_string()),
        })
        .unwrap();
    assert!(!db.memory_source_removed(&memory.id).unwrap());
    db.mutate_conversation_message(&chat.id, &source.id, false)
        .unwrap();
    assert!(db.memory_source_removed(&memory.id).unwrap());
    let log = db.memory_activity(false, 20, 0).unwrap();
    let created = log
        .iter()
        .find(|event| event.memory_id.as_deref() == Some(&memory.id))
        .unwrap();
    assert!(created.source_removed);
    assert!(created.conversation_id.is_none());
    assert_eq!(db.get_conversation(&chat.id).unwrap().messages.len(), 1);
    assert_eq!(
        db.find_memory(&memory.id).unwrap().unwrap().content,
        "项目使用坐标系 4490"
    );
}

#[test]
fn permanent_memory_removal_only_retains_the_action_and_redacts_sensitive_messages() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("测试").unwrap();
    db.add_message(&message(chat.id.clone(), "api_key = placeholder"))
        .unwrap();
    let memory = db
        .create_memory(&CreateMemoryRequest {
            content: "使用深色主题".into(),
            category: "preference".into(),
            source: "manual".into(),
            source_conversation_id: Some(chat.id),
            metadata: None,
        })
        .unwrap();
    assert!(db
        .memory_activity(false, 20, 0)
        .unwrap()
        .iter()
        .any(|event| event.kind == "memory_created"));
    db.delete_memory(&memory.id).unwrap();
    assert!(db.memory_history(&memory.id).unwrap().is_empty());
    let journal = db.memory_activity(false, 20, 0).unwrap();
    assert_eq!(journal.len(), 2);
    assert!(journal
        .iter()
        .any(|event| event.kind == "memory_deleted" && event.content.is_none()));
    assert!(journal
        .iter()
        .any(|event| event.content.as_deref() == Some("此条消息含敏感内容，已隐藏正文。")));
}

#[test]
fn permanent_memory_removal_erases_sync_payloads_and_rebases_deletion_on_replay() {
    use crate::modules::cloud::domain::SyncOperation;
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = "synced-memory";
    let payload = serde_json::json!({"schema_version":1,"content":"private body","category":"note","source":"manual"});
    db.apply_remote_sync_change("memory", id, 1, SyncOperation::Upsert, Some(&payload), 1)
        .unwrap();
    db.update_memory(
        id,
        &crate::db::UpdateMemoryRequest {
            content: Some("local edit".into()),
            category: None,
            metadata: None,
        },
    )
    .unwrap();
    db.capture_sync_candidates().unwrap();
    assert!(db
        .apply_remote_sync_change("memory", id, 2, SyncOperation::Upsert, Some(&payload), 2)
        .unwrap());
    db.delete_memory(id).unwrap();
    db.apply_remote_sync_change("memory", id, 3, SyncOperation::Upsert, Some(&payload), 3)
        .unwrap();

    assert!(db.find_memory(id).unwrap().is_none());
    assert!(db.memory_history(id).unwrap().is_empty());
    let conn = db.conn();
    let copies: i64 = conn.query_row("SELECT
        (SELECT COUNT(*) FROM cloud_sync_outbox WHERE entity_type='memory' AND entity_id=?1 AND payload_json IS NOT NULL)
        + (SELECT COUNT(*) FROM cloud_sync_conflicts WHERE entity_type='memory' AND entity_id=?1)
        + (SELECT COUNT(*) FROM cloud_synced_entities WHERE entity_type='memory' AND entity_id=?1 AND payload_json IS NOT NULL)", [id], |row| row.get(0)).unwrap();
    assert_eq!(copies, 0);
    let deletion: (String, i64) = conn.query_row("SELECT operation,base_revision FROM cloud_sync_outbox WHERE entity_type='memory' AND entity_id=?1", [id], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    assert_eq!(deletion, ("delete".into(), 3));
}

#[test]
fn historical_backfill_runs_once_and_does_not_restore_a_purged_entry() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let chat = db.create_conversation("旧对话").unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    {
        let conn = db.conn();
        conn.execute("DELETE FROM settings WHERE key=?1", [BACKFILL_KEY])
            .unwrap();
        conn.execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES('historical',?1,'user','旧问候',?2)", params![chat.id, now]).unwrap();
        conn.execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES('branch-copy',?1,'user','复制的消息',1)", [&chat.id]).unwrap();
    }
    db.initialize_memory_activity().unwrap();
    let entries = db.memory_activity(false, 20, 0).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].content.as_deref(), Some("旧问候"));
    assert!(db.remove_memory_activity(&entries[0].id).unwrap());
    db.initialize_memory_activity().unwrap();
    assert!(db.memory_activity(false, 20, 0).unwrap().is_empty());
    let recent = db.memory_activity(true, 20, 0).unwrap();
    assert_eq!(recent[0].content.as_deref(), Some("旧问候"));
}
