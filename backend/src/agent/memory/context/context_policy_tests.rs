use super::*;
use crate::db::{memory_governance::WithdrawMemoryRequest, CreateMemoryRequest};
use crate::integrations::secret::InMemorySecretStore;

#[test]
fn narrow_followup_keeps_the_group_and_does_not_capture_another_topic() {
    let all = "综合全部同步注释";
    let history = [ChatMessage::user(all)];
    for (message, query) in [
        ("那第 201 条的结论呢？", "第201条同步注释"),
        ("第二百零一条呢", "第201条同步注释"),
        ("最后一条只说要点", "最后一条同步注释"),
        ("只看「某个选段」呢", "「某个选段」的注释"),
        ("只说时长", "时长的注释"),
        ("第 3 条和第 197 条分别是什么", "第3条、第197条同步注释"),
    ] {
        let anchor = chat_memory_query(message, &history);
        assert_eq!(anchor, all, "{message}");
        assert_eq!(crate::db::note_query(message, anchor), query);
    }
    for question in [
        "第 201 条公交路线",
        "只看文件",
        "换个话题，最后一条",
        "只用当前文档",
    ] {
        assert_eq!(chat_memory_query(question, &history), question);
    }
}

#[test]
fn annotation_synthesis_keeps_the_source_across_missing_conditions_and_late_ordinals() {
    let all = "把本对话所有注释综合起来，算累计注水量、存量和溢出量";
    let mut history = vec![ChatMessage::user(all)];
    for question in [
        "那如果把时间换成 6 分钟呢？",
        "再综合一遍，哪些能确定？",
        "缺什么条件？",
        "这样还能算吗",
        "那第九条呢？",
        "第十七条呢",
        "第 17 条注释是什么？",
        "再算一遍",
    ] {
        assert_eq!(chat_memory_query(question, &history), all, "{question}");
        history.push(ChatMessage::user(question));
    }
    for next in [
        "「k」和「时间」这两条注释呢？",
        "不要再按这两条注释算了",
        "换个话题，缺什么条件？",
        "第九条公交路线怎么走？",
        "申请奖学金还缺什么条件？",
        "再综合一下刚上传的文档",
    ] {
        assert_eq!(chat_memory_query(next, &history), next, "{next}");
    }
    history.push(ChatMessage::user("换个话题，聊聊概率"));
    assert_eq!(chat_memory_query("缺什么条件？", &history), "缺什么条件？");
    assert_eq!(chat_memory_query("第十七条呢", &[]), "第十七条呢");
}

#[test]
fn annotation_followups_keep_the_named_group_until_a_new_topic_or_selection() {
    let pair = "比较「速率」和「时间」的同步注释";
    let single = "「路程」这条注释是什么？";
    let mut history = vec![ChatMessage::user(pair)];
    for question in [
        "把这两条合起来算一下",
        "它们之间是什么关系？",
        "那如果把时间改成 6 分钟呢",
        "那第一条呢？",
        "第二条呢",
        "再举个例子",
    ] {
        assert_eq!(chat_memory_query(question, &history), pair, "{question}");
        history.push(ChatMessage::user(question));
    }
    history.push(ChatMessage::user(pair));
    for next in [
        single,
        "列出我的全部同步注释",
        "不要参考这两条注释",
        "换个话题，举个例子解释抽样",
        "第一个发现这个定律的人是谁？",
        "这条路线怎么走？",
        "那如果把会议时间改成下午呢",
        "给我加一个提醒",
    ] {
        assert_eq!(chat_memory_query(next, &history), next);
    }
    history.push(ChatMessage::user(single));
    assert_eq!(chat_memory_query("按这条注释举个例子", &history), single);
    history.push(ChatMessage::user("今天的作业有几题？"));
    assert_eq!(chat_memory_query("那第二条呢", &history), "那第二条呢");
}

#[tokio::test]
async fn annotation_followups_are_scoped_current_and_not_general_pins() {
    use crate::db::chat_annotations::{Edit, Selection};
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let id = db.create_conversation("矩阵课").unwrap().id;
    let other = db.create_conversation("另一课").unwrap().id;
    db.conn().execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES('a',?1,'assistant','向量的方向和点积',1)",[&id]).unwrap();
    let add = |quote: &str, body: &str| {
        let input:Selection=serde_json::from_value(serde_json::json!({"message_id":"a","quote":quote,"start":0,"end":2,"body":body,"origin":"ai","sync_memory":true})).unwrap();
        db.add_annotation(&id, input).unwrap()
    };
    let earlier = add("方向", "向量方向的备忘");
    db.conn()
        .execute(
            "UPDATE memories SET updated_at=1 WHERE id=?1",
            [earlier.memory_id.unwrap()],
        )
        .unwrap();
    let note = add("点积", "点积速记，口令为青松");
    let builder = MemoryContextBuilder::new(
        db.clone(),
        &ModelConfig::default(),
        Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new()))),
    );
    let inject = |q: &'static str| {
        builder.build_with_policy(
            q,
            MemoryContextScope::Conversation(&id),
            MemoryContextPolicy::default(),
        )
    };
    let specific = "我给「方向」的注释是什么？";
    let found = inject(specific).await.unwrap().injected_text;
    assert!(found.contains("方向的备忘") && !found.contains("青松"));
    assert!(inject("「k」的注释是什么？")
        .await
        .unwrap()
        .memories
        .is_empty());
    assert_eq!(
        chat_memory_query("再举个例子", &[ChatMessage::user(specific)]),
        specific
    );
    let initial = "刚才同步的注释是什么？";
    let result = inject(initial).await.unwrap();
    assert!(result.injected_text.contains("青松"));
    assert!(!result.injected_text.contains("方向"));
    for q in ["", "谢谢", "为什么天空是蓝色的", "帮我写注释"] {
        assert!(inject(q).await.unwrap().memories.is_empty(), "{q}");
    }
    assert!(inject("点积速记")
        .await
        .unwrap()
        .injected_text
        .contains("青松"));
    assert!(builder
        .build_with_policy(
            initial,
            MemoryContextScope::Conversation(&other),
            MemoryContextPolicy::default()
        )
        .await
        .unwrap()
        .memories
        .is_empty());
    let follow = "按这条注释中的口令举个反例";
    assert_eq!(
        chat_memory_query(follow, &[ChatMessage::user(initial)]),
        initial
    );
    assert_eq!(
        chat_memory_query("那这条呢", &[ChatMessage::user(follow)]),
        follow
    );
    assert_eq!(
        chat_memory_query(
            "再举一个",
            &[ChatMessage::user(initial), ChatMessage::user(follow)]
        ),
        initial
    );
    assert_eq!(
        chat_memory_query("为什么天空是蓝色的", &[ChatMessage::user(initial)]),
        "为什么天空是蓝色的"
    );
    let update = |expected_revision: i64, sync_memory: bool| -> Edit {
        serde_json::from_value(serde_json::json!({"expected_revision":expected_revision,"body":"点积速记，口令改为翠柏","origin":"user","sync_memory":sync_memory})).unwrap()
    };
    let edited = db
        .edit_annotation(&id, &note.id, update(note.revision, true))
        .unwrap();
    let result = inject(follow).await.unwrap();
    assert!(result.injected_text.contains("翠柏") && !result.injected_text.contains("青松"));
    db.edit_annotation(&id, &edited.id, update(edited.revision, false))
        .unwrap();
    assert!(inject("点积速记").await.unwrap().memories.is_empty());
    let result = inject(initial).await.unwrap();
    assert!(!result.injected_text.contains("翠柏") && !result.injected_text.contains("青松"));
}

#[tokio::test]
async fn shared_context_policy_keeps_bounds_withdrawal_and_delegation_exclusion() {
    let path = std::env::temp_dir().join(format!("context-policy-{}.db", uuid::Uuid::new_v4()));
    let db = Database::new(&path).unwrap();
    let memory = db
        .create_memory(&CreateMemoryRequest {
            content: "integration sample note about the active local project".into(),
            category: "note".into(),
            source: "manual".into(),
            source_conversation_id: None,
            metadata: None,
        })
        .unwrap();
    let resolver = Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new())));
    let builder = MemoryContextBuilder::new(db.clone(), &ModelConfig::default(), resolver);
    let policy = MemoryContextPolicy {
        max_chars: 24,
        max_item_chars: 8,
        ..Default::default()
    };
    let result = builder
        .build_with_policy("integration sample", MemoryContextScope::Profile, policy)
        .await
        .unwrap();
    assert_eq!(result.memories.len(), 1);
    assert!(result.injected_text.chars().count() <= 24);
    assert!(result
        .manifest
        .entries
        .iter()
        .any(|entry| entry.source_id == memory.id && entry.status == ContextStatus::Truncated));
    let blocked = builder
        .build_with_policy(
            "integration sample",
            MemoryContextScope::Profile,
            MemoryContextPolicy {
                restrict_memory: true,
                restrict_knowledge: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(blocked.memories.is_empty() && blocked.injected_text.is_empty());
    assert_eq!(blocked.manifest.entries[0].status, ContextStatus::Excluded);
    let revision = db.memory_governance(&memory.id).unwrap().revision;
    db.withdraw_memory(
        &memory.id,
        &WithdrawMemoryRequest {
            expected_revision: revision,
            reason: "fixture withdrawal".into(),
        },
    )
    .unwrap();
    let result = builder
        .build_with_policy("integration sample", MemoryContextScope::Profile, policy)
        .await
        .unwrap();
    assert!(result.memories.is_empty());
    drop(builder);
    drop(db);
    let _ = std::fs::remove_file(path);
}
