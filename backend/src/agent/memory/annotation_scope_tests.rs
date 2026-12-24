use super::*;
use crate::db::{
    chat_annotations::{Annotation, Edit, Selection},
    memory_governance::WithdrawMemoryRequest,
};
use crate::integrations::secret::InMemorySecretStore;
use serde_json::json;

fn add(db: &Database, id: &str, quote: &str, body: &str, sync: bool) -> Annotation {
    let message = uuid::Uuid::new_v4().to_string();
    db.conn()
        .execute(
            "INSERT INTO messages(id, conversation_id, role, content, created_at)
             VALUES (?1, ?2, 'assistant', ?3, 1)",
            rusqlite::params![message, id, quote],
        )
        .unwrap();
    let input: Selection = serde_json::from_value(json!({
        "message_id": message, "quote": quote, "start": 0, "end": quote.encode_utf16().count(),
        "body": body, "origin": "user", "sync_memory": sync,
    }))
    .unwrap();
    db.add_annotation(id, input).unwrap()
}

async fn lookup(db: &Database, id: &str, query: &str) -> MemoryContext {
    MemoryContextBuilder::new(
        db.clone(),
        &ModelConfig::default(),
        Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new()))),
    )
    .build_with_policy(
        query,
        MemoryContextScope::Conversation(id),
        MemoryContextPolicy {
            allow_embedding: false,
            top_k: 8,
            ..Default::default()
        },
    )
    .await
    .unwrap()
}

fn ids(result: &MemoryContext) -> Vec<&str> {
    result
        .memories
        .iter()
        .map(|m| m.memory.id.as_str())
        .collect()
}

#[tokio::test]
async fn requested_pair_follows_query_order_and_excludes_similar_unselected_notes() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("注水实验").unwrap().id;
    let time = add(&db, &id, "时长", "实验持续六分钟", true)
        .memory_id
        .unwrap();
    let rate = add(&db, &id, "速率", "水泵每分钟注入三升", true)
        .memory_id
        .unwrap();
    add(
        &db,
        &id,
        "其他实验",
        "速率和时长变化时总量另算，标记紫鹭",
        true,
    );

    let pair = lookup(&db, &id, "结合「速率」与「时长」两条注释，算总量").await;
    assert_eq!(ids(&pair), [rate.as_str(), time.as_str()]);
    let text = &pair.injected_text;
    assert!(text.find("每分钟注入三升").unwrap() < text.find("持续六分钟").unwrap());
    assert!(!text.contains("紫鹭"));

    let reverse = lookup(&db, &id, "结合「时长」与「速率」两条注释，算总量").await;
    assert_eq!(ids(&reverse), [time.as_str(), rate.as_str()]);
}

#[tokio::test]
async fn pair_uses_current_revision_and_withdrawing_one_keeps_only_its_requested_peer() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("行驶速度").unwrap().id;
    let k = add(&db, &id, "k", "速度旧值每秒五米", true);
    let t = add(&db, &id, "t", "行驶四秒", true).memory_id.unwrap();
    add(&db, &id, "距离", "终点在西门", true);
    let query = "比较「k」和「t」的注释";
    let edit: Edit = serde_json::from_value(json!({
        "expected_revision": k.revision, "body": "速度改为每秒六米",
        "origin": "user", "sync_memory": true,
    }))
    .unwrap();
    let revised = db.edit_annotation(&id, &k.id, edit).unwrap();
    let mid = revised.memory_id.unwrap();
    let pair = lookup(&db, &id, query).await;
    assert_eq!(ids(&pair), [mid.as_str(), t.as_str()]);
    assert!(pair.injected_text.contains("每秒六米"));
    assert!(!pair.injected_text.contains("每秒五米"));

    db.withdraw_memory(
        &mid,
        &WithdrawMemoryRequest {
            expected_revision: db.memory_governance(&mid).unwrap().revision,
            reason: "撤回单项".into(),
        },
    )
    .unwrap();
    let remaining = lookup(&db, &id, query).await;
    assert_eq!(ids(&remaining), [t.as_str()]);
    let scope = remaining.note_scope.as_ref().unwrap();
    assert_eq!(
        (scope.active_total, scope.matched, scope.supplied),
        (2, 1, 1)
    );
    assert_eq!(scope.targets[0].withdrawn, 1);
    assert_eq!(scope.targets[1].active, 1);
    let gone = lookup(&db, &id, "「k」的注释还在同步吗？").await;
    let details = gone.note_scope.unwrap();
    assert_eq!(
        (
            details.active_total,
            details.matched,
            details.targets[0].withdrawn
        ),
        (2, 0, 1)
    );
    assert!(gone.injected_text.is_empty());
    let missing = lookup(&db, &id, "「未曾录入」的注释还在吗？")
        .await
        .note_scope
        .unwrap();
    assert_eq!(
        (
            missing.active_total,
            missing.matched,
            missing.targets[0].withdrawn
        ),
        (2, 0, 0)
    );
    assert!(remaining.injected_text.contains("行驶四秒"));
    for excluded in ["每秒六米", "每秒五米", "西门"] {
        assert!(!remaining.injected_text.contains(excluded));
    }
    assert!(lookup(&db, &id, "「k」的注释有哪些？")
        .await
        .memories
        .is_empty());
    let all = lookup(&db, &id, "总结这段对话的所有注释").await;
    assert_eq!(all.memories.len(), 2);
    assert!(all.injected_text.contains("西门") && all.injected_text.contains("行驶四秒"));
}

#[tokio::test]
async fn identical_quotes_keep_both_sources_without_local_or_other_conversation_data() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("多义符号").unwrap().id;
    let other = db.create_conversation("另一课").unwrap().id;
    let a = add(&db, &id, "k", "水箱中的流量", true).memory_id.unwrap();
    let b = add(&db, &id, "k", "小车的速率", true).memory_id.unwrap();
    add(&db, &id, "k", "本地草稿", false);
    add(&db, &other, "k", "另一课的常量", true);
    add(&db, &id, "kt", "乘积而非单个符号", true);

    let found = lookup(&db, &id, "「k」的注释有哪些？").await;
    let found_ids = ids(&found);
    assert_eq!(found_ids.len(), 2);
    assert!(found_ids.contains(&a.as_str()) && found_ids.contains(&b.as_str()));
    assert!(found.injected_text.contains("流量") && found.injected_text.contains("速率"));
    for excluded in ["本地草稿", "另一课的常量", "乘积"] {
        assert!(!found.injected_text.contains(excluded));
    }
}

#[tokio::test]
async fn explicit_list_covers_every_batch_without_duplicates() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("复习清单").unwrap().id;
    for n in 1..=19 {
        add(&db, &id, &format!("选段{n}"), &format!("要点第{n}条"), true);
    }
    let result = lookup(&db, &id, "总结这段对话的所有注释").await;
    let mut returned = ids(&result);
    assert_eq!(returned.len(), 19);
    returned.sort_unstable();
    returned.dedup();
    assert_eq!(returned.len(), 19);
    assert_eq!(result.injected_text.matches("要点第").count(), 19);
    assert!(result.injected_text.contains("[注释批次 3/3]"));
    assert_eq!(result.note_scope.as_ref().unwrap().supplied, 19);
    let ninth = lookup(&db, &id, "第9条同步注释").await;
    assert_eq!(ids(&ninth), vec![result.memories[8].memory.id.as_str()]);
    assert!(ninth.injected_text.contains("[注释 9]") && !ninth.injected_text.contains("[注释 1]"));
    let absent = lookup(&db, &id, "第20条同步注释").await;
    assert_eq!(absent.note_scope.unwrap().source_position, Some(20));
    assert!(absent.memories.is_empty());
    let long = (1..=19)
        .map(|i| format!("「选段{i}」"))
        .collect::<Vec<_>>()
        .join("、");
    let question = format!("请比较这些注释 {} {long}", "逐一核对".repeat(130));
    let asked = lookup(&db, &id, &question).await;
    assert_eq!(asked.memories.len(), 19);
    assert!(asked
        .memories
        .last()
        .unwrap()
        .memory
        .content
        .contains("要点第19条"));
}
