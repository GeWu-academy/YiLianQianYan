use super::*;
#[test]
fn approval_grounding_reloads_actual_last_user_question_and_canonical_tail() {
    let path = std::env::temp_dir().join(format!("approval-grounding-{}.db", uuid::Uuid::new_v4()));
    let db = Database::new(&path).unwrap();
    let text = format!(
        "{}\nCANONICAL_TAIL_7429 对应的审批后答案是海棠。",
        "普通资料。".repeat(130_000)
    );
    let (document, _) = db
        .import_knowledge(
            "source",
            "审批参考资料.txt",
            "text/plain",
            "grounding-source",
            text.len() as i64,
            &text,
        )
        .unwrap();
    let conversation = db.create_conversation("grounded approval").unwrap();
    db.persist_chat_message(
        &conversation.id,
        &ChatMessage::user("请查找 CANONICAL_TAIL_7429"),
        1,
    )
    .unwrap();
    let mut tool = ChatMessage::user("工具返回与原问题不同的无关内容");
    tool.role = "tool".into();
    tool.tool_call_id = Some("actual-tool".into());
    db.persist_chat_message(&conversation.id, &tool, 2).unwrap();
    let history = db.load_chat_messages(&conversation.id).unwrap();
    let mut initial = "base prompt".to_string();
    append_with_manifest(&db, &mut initial, "请查找 CANONICAL_TAIL_7429", false).unwrap();
    let mut resumed = "base prompt".to_string();
    append_for_resume_with_manifest(&db, &mut resumed, &history, false).unwrap();
    assert_eq!(resumed, initial);
    assert!(resumed.contains("对应的审批后答案是海棠"));
    assert!(resumed.contains(&document.id));
    assert_eq!(resumed.matches("## 外部知识资料").count(), 1);
    let mut restricted = "bound scope".to_string();
    append_for_resume_with_manifest(&db, &mut restricted, &history, true).unwrap();
    assert_eq!(restricted, "bound scope");
    let mut protocol_only = "base prompt".to_string();
    append_for_resume_with_manifest(&db, &mut protocol_only, &[], false).unwrap();
    assert_eq!(protocol_only, "base prompt");
    drop(db);
    std::fs::remove_file(path).unwrap();
}
