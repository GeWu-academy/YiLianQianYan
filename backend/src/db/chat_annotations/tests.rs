use super::*;
use crate::db::{memory_governance::WithdrawMemoryRequest, RetrieveQuery};

fn fixture() -> (Database, String) {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("注释").unwrap().id;
    for (n, role) in ["user", "assistant", "tool"].into_iter().enumerate() {
        db.conn().execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?1,?2,?1,?3,?4)",
            params![role,id,"**矩阵**乘法",n as i64+1]).unwrap();
    }
    (db, id)
}

fn request(sync: bool) -> Selection {
    serde_json::from_value(
        serde_json::json!({"message_id":"assistant","quote":"矩阵乘法","start":0,"end":4,
        "body":"必须检查维度","origin":"ai","sync_memory":sync}),
    )
    .unwrap()
}

fn edit(note: &Annotation, sync: bool) -> Edit {
    Edit {
        expected_revision: note.revision,
        content: Content {
            body: "先检查矩阵维度".into(),
            origin: "user".into(),
            sync_memory: sync,
        },
    }
}

#[test]
fn consent_scoped_recall_revision_withdrawal_and_reactivation() {
    let (db, id) = fixture();
    let other = db.create_conversation("独立对话").unwrap().id;
    let local = db.add_annotation(&id, request(false)).unwrap();
    assert!(local.memory_id.is_none());
    assert!(db.search_memories("矩阵", 10).unwrap().is_empty());
    let linked = db
        .edit_annotation(&id, &local.id, edit(&local, true))
        .unwrap();
    let mid = linked.memory_id.as_deref().unwrap();
    assert_eq!(db.get_memory(mid).unwrap().category, "note");
    let recall = |conversation: &str| {
        db.retrieve_scoped_memories(
            &RetrieveQuery {
                q: "矩阵维度".into(),
                top_k: 10,
                category: None,
            },
            None,
            None,
            Some(conversation),
            true,
        )
        .unwrap()
    };
    assert_eq!(recall(&id).len(), 1);
    assert!(recall(&other).is_empty());
    let mut change = edit(&linked, true);
    change.content.body = "矩阵维度要匹配".into();
    let updated = db.edit_annotation(&id, &local.id, change).unwrap();
    assert_eq!(updated.memory_id, linked.memory_id);
    assert!(db.get_memory(mid).unwrap().content.contains("要匹配"));
    assert_eq!(
        db.memory_history(mid).unwrap()[0]
            .source_message_id
            .as_deref(),
        Some("assistant")
    );
    db.withdraw_memory(
        mid,
        &WithdrawMemoryRequest {
            expected_revision: db.memory_governance(mid).unwrap().revision,
            reason: "手动撤回".into(),
        },
    )
    .unwrap();
    assert!(recall(&id).is_empty());
    assert!(db
        .edit_annotation(&id, &local.id, edit(&updated, true))
        .is_err());
    let withdrawn = db.annotations(&id).unwrap().pop().unwrap();
    assert!(!withdrawn.sync_memory && withdrawn.memory_id.is_none());
    let restored = db
        .edit_annotation(&id, &local.id, edit(&withdrawn, true))
        .unwrap();
    assert_eq!(restored.memory_id, linked.memory_id);
    let off = db
        .edit_annotation(&id, &local.id, edit(&restored, false))
        .unwrap();
    assert!(recall(&id).is_empty());
    let on = db
        .edit_annotation(&id, &local.id, edit(&off, true))
        .unwrap();
    assert_eq!(on.memory_id, linked.memory_id);
    assert_eq!(recall(&id).len(), 1);
    db.delete_annotation(&id, &local.id, on.revision).unwrap();
    assert!(recall(&id).is_empty());
    assert!(db.annotations(&id).unwrap().is_empty());
}

#[test]
fn invalid_requests_and_duplicate_memory_leave_no_partial_records() {
    let (db, id) = fixture();
    let other = db.create_conversation("other").unwrap().id;
    assert!(db.add_annotation(&other, request(true)).is_err());
    let mut hidden = request(false);
    hidden.message_id = "tool".into();
    assert!(db.add_annotation(&id, hidden).is_err());
    let mut invalid = request(true);
    invalid.content.body = "  ".into();
    assert!(db.add_annotation(&id, invalid).is_err());
    let note = db.add_annotation(&id, request(true)).unwrap();
    assert!(db.add_annotation(&id, request(true)).is_err());
    assert!(db
        .edit_annotation(&other, &note.id, edit(&note, false))
        .is_err());
    assert!(db
        .delete_annotation(&other, &note.id, note.revision)
        .is_err());
    assert!(db.delete_annotation(&id, &note.id, 0).is_err());
    assert_eq!(db.annotations(&id).unwrap().len(), 1);
    db.delete_memory(note.memory_id.as_deref().unwrap())
        .unwrap();
    let local = db.annotations(&id).unwrap().pop().unwrap();
    assert!(local.memory_id.is_none() && !local.sync_memory);
    assert!(local.revision > note.revision);
}

#[test]
fn source_deletion_and_rollback_withdraw_memory() {
    for action in ["rollback", "message", "conversation"] {
        let (db, id) = fixture();
        db.conn()
            .execute("DELETE FROM messages WHERE role='tool'", [])
            .unwrap();
        let note = db.add_annotation(&id, request(true)).unwrap();
        match action {
            "rollback" => {
                db.mutate_conversation_message(&id, "user", true).unwrap();
            }
            "message" => {
                db.mutate_conversation_message(&id, "assistant", false)
                    .unwrap();
            }
            _ => db.delete_conversation(&id).unwrap(),
        }
        assert!(read(&db.conn(), &id, None).unwrap().is_empty());
        assert_eq!(
            db.memory_governance(note.memory_id.as_deref().unwrap())
                .unwrap()
                .status,
            "withdrawn"
        );
    }
}
