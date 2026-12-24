use super::*;
use crate::db::{memory_candidates::AcceptCandidate, MemoryRecallScope, MessageRow, RetrieveQuery};

fn add(db: &Database, chat: &str, role: &str, text: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    db.add_message(&MessageRow {
        id: id.clone(),
        conversation_id: chat.to_owned(),
        role: role.to_owned(),
        content: text.to_owned(),
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
        created_at: chrono::Utc::now().timestamp_millis(),
    })
    .unwrap();
    format!("message:{id}")
}
fn recall(db: &Database, chat: &str, query: &str) -> Vec<String> {
    db.retrieve_memory_candidates(
        &RetrieveQuery {
            q: query.into(),
            top_k: 8,
            category: None,
        },
        None,
        None,
        MemoryRecallScope {
            conversation_id: Some(chat),
            ..Default::default()
        },
    )
    .unwrap()
    .into_iter()
    .map(|item| item.memory.content)
    .collect()
}
fn review(content: &str, category: &str, scope: MemoryScope) -> AcceptCandidate {
    AcceptCandidate {
        content: content.into(),
        category: category.into(),
        scope,
        relationship: None,
    }
}
#[test]
fn recent_review_groups_equivalent_facts_and_new_chat_can_recall_only_after_acceptance() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let a = db.create_conversation("甲").unwrap().id;
    let b = db.create_conversation("乙").unwrap().id;
    let c = db.create_conversation("丙").unwrap().id;
    add(&db, &a, "user", "我是青湖大学的学生，告诉我放假时间");
    add(&db, &b, "user", "我就读于青湖大学，我偏好简短回复");
    add(&db, &a, "assistant", "我就读于蓝海大学");
    add(&db, &b, "user", "我喜欢浅色，但是别记住");
    let ids = db.stage_recent_memories().unwrap();
    assert_eq!(ids.len(), 2);
    assert!(db.stage_recent_memories().unwrap().is_empty());
    assert!(recall(&db, &c, "青湖大学").is_empty());
    let proposals = db.memory_candidates(30, 0).unwrap();
    let first = &proposals[0];
    assert_eq!(first.category, "fact");
    assert_eq!(first.content, "我就读于青湖大学");
    assert_eq!(first.recent.as_ref().unwrap().sources.len(), 2);
    let saved = db
        .accept_memory_candidate(
            &first.id,
            review(&first.content, "fact", MemoryScope::Profile),
        )
        .unwrap();
    assert!(saved.metadata.unwrap().contains("reviewed_recent"));
    assert_eq!(recall(&db, &c, "青湖大学"), vec![first.content.clone()]);
    assert!(db.dismiss_memory_candidate(&proposals[1].id).unwrap());
    add(&db, &a, "user", "我喜欢简短回复");
    assert!(db.stage_recent_memories().unwrap().is_empty());
}

#[test]
fn short_term_review_drops_edited_deleted_automated_expired_and_failed_sources() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let a = db.create_conversation("甲").unwrap().id;
    let first = add(&db, &a, "user", "我偏好简洁回答");
    add(&db, &a, "user", "我喜欢简短回答");
    let old = add(&db, &a, "user", "我喜欢散步");
    db.conn()
        .execute(
            "UPDATE memory_activity SET recorded_at=1 WHERE id=?1",
            [old],
        )
        .unwrap();
    let auto = add(&db, &a, "user", "我喜欢唱歌");
    db.conn()
        .execute(
            "UPDATE memory_activity SET kind='automation_message' WHERE id=?1",
            [auto],
        )
        .unwrap();
    let failed = add(&db, &a, "user", "我喜欢折纸");
    db.conn()
        .execute(
            "INSERT INTO conversation_turns VALUES('failed',?1,?2,'failed',1,2)",
            params![a, failed.trim_start_matches("message:")],
        )
        .unwrap();
    let id = db.stage_recent_memories().unwrap().pop().unwrap();
    assert_eq!(db.memory_candidates(20, 0).unwrap().len(), 1);
    db.remove_memory_activity(&first).unwrap();
    assert!(db.memory_candidates(20, 0).unwrap().is_empty());
    assert!(db
        .accept_memory_candidate(
            &id,
            review("我喜欢简短回答", "preference", MemoryScope::Profile)
        )
        .is_err());
    let edited = add(&db, &a, "user", "我习惯先说结论");
    assert_eq!(db.stage_recent_memories().unwrap().len(), 1);
    db.revise_activity(&edited, 1, "已更正").unwrap();
    assert!(db.memory_candidates(20, 0).unwrap().is_empty());
    assert!(db.stage_recent_memories().unwrap().is_empty());
}

#[test]
fn recent_local_preference_does_not_become_profile_knowledge() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let a = db.create_conversation("甲").unwrap().id;
    let b = db.create_conversation("乙").unwrap().id;
    let text = "我喜欢先说结论";
    add(&db, &a, "user", "仅在本对话中，我喜欢先说结论");
    let id = db.stage_recent_memories().unwrap().pop().unwrap();
    assert!(db
        .accept_memory_candidate(&id, review(text, "preference", MemoryScope::Profile))
        .is_err());
    db.accept_memory_candidate(&id, review(text, "preference", MemoryScope::Conversation))
        .unwrap();
    assert_eq!(recall(&db, &a, "先说结论"), vec![text]);
    assert!(recall(&db, &b, "先说结论").is_empty());
}
