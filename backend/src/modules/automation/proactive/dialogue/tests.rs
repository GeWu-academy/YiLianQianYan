use super::*;

fn database() -> Database {
    Database::new(std::path::Path::new(":memory:")).unwrap()
}

#[test]
fn commits_one_local_assistant_message_and_reuses_the_same_history() {
    let db = database();
    let id = thread_id(None);
    let text = "已发现拖动跨格时缺少帧率数据。";
    append(&db, None, &id, "first", text, 100).unwrap();
    append(&db, None, &id, "first", text, 110).unwrap();
    let result = db.get_conversation(&id).unwrap();
    assert_eq!(result.messages.len(), 1);
    assert_eq!(result.messages[0].role, "assistant");
    assert_eq!(result.updated_at, 100);
    assert!(result.title.starts_with("小涟主动跟进"));
    assert_eq!(db.list_conversations().unwrap().len(), 1);
    assert_eq!(
        db.load_chat_messages(&id).unwrap()[0].content.as_deref(),
        Some(text)
    );
    let count:i64=db.conn().query_row("SELECT count(*) FROM memory_activity WHERE conversation_id=?1 AND kind='assistant_message'",[&id],|r|r.get(0)).unwrap();
    assert_eq!(count, 1);
    append(&db, None, &id, "second", "补充检查", 120).unwrap();
    assert_eq!(db.get_conversation(&id).unwrap().messages.len(), 2);
}

#[test]
fn posting_does_not_interrupt_an_active_or_parked_conversation() {
    let db = database();
    let id = thread_id(None);
    append(&db, None, &id, "first", "项目复盘", 100).unwrap();
    for status in ["running", "waiting_input", "waiting_approval"] {
        db.conn()
            .execute(
                "UPDATE conversations SET run_status=?1 WHERE id=?2",
                params![status, id],
            )
            .unwrap();
        assert!(append(&db, None, &id, "second", "更新", 110).is_err());
        assert_eq!(db.get_conversation(&id).unwrap().messages.len(), 1);
    }
}

#[test]
fn scopes_do_not_mix_and_invalid_binding_leaves_no_partial_post() {
    let db = database();
    let bad = thread_id(Some("missing"));
    assert!(append(&db, Some("missing"), &bad, "other", "不可见", 80).is_err());
    assert!(db.find_conversation(&bad).unwrap().is_none());
    let space = db.ensure_default_workspace(".").unwrap();
    let scoped = thread_id(Some(&space));
    assert_ne!(scoped, thread_id(None));
    append(&db, Some(&space), &scoped, "private", "项目事实", 100).unwrap();
    assert_eq!(
        db.conversation_workspace(&scoped).unwrap(),
        Some(space.clone())
    );
    db.conn()
        .execute(
            "DELETE FROM settings WHERE key='conversation_workspace:'||?1",
            [&scoped],
        )
        .unwrap();
    assert!(append(&db, Some(&space), &scoped, "changed", "新的事实", 110).is_err());
    assert_eq!(db.get_conversation(&scoped).unwrap().messages.len(), 1);
    let personal = thread_id(None);
    assert!(append(&db, None, &personal, "private", "重复 ID", 200).is_err());
    assert!(db.find_conversation(&personal).unwrap().is_none());
}

#[test]
fn evidence_does_not_inject_clickable_markdown() {
    let line = excerpt("![提交](demo)\n<iframe>\t文本", 60);
    assert!(!line.contains(['[', ']', '<', '>', '\n', '\t']));
    assert_eq!(excerpt("拖动响应", 2), "拖动…");
}
