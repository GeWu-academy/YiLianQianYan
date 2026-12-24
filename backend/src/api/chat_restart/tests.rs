use super::*;
use crate::db::{ConversationRunStatus, MessageRow};
use serde_json::json;

#[tokio::test]
async fn interrupted_reads_only_roll_back_the_uncommitted_tail() {
    for (tool, want) in [
        ("read_file", true),
        ("software_observe", true),
        ("write_file", false),
        ("software_control", false),
    ] {
        let tail:Vec<ChatMessage>=serde_json::from_value(json!([
            {"role":"assistant","tool_calls":[{"id":"id","type":"function","function":{"name":tool,"arguments":"{}"}}]},
            {"role":"tool","tool_call_id":"id","name":tool,"content":"{\"reason\":\"run_terminated_after_execution_started\"}"}
        ])).unwrap();
        assert_eq!(discardable_read_batch(&tail), want);
    }
}
#[tokio::test]
async fn incomplete_batch_rolls_back_receipts_and_keeps_last_read_checkpoint() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    init(&db).unwrap();
    let id = db.create_conversation("reading").unwrap().id;
    let msgs: Vec<ChatMessage> = serde_json::from_value(json!([
        {"role":"user","content":"观察并核对"},
        {"role":"assistant","tool_calls":[{"id":"r","type":"function","function":{"name":"software_observe","arguments":"{}"}}]},
        {"role":"tool","tool_call_id":"r","name":"software_observe","content":"已核对"}
    ])).unwrap();
    let user = MessageRow::from_chat_message(&id, &msgs[0], 1).unwrap();
    let turn = db.accept_conversation_turn(&user).unwrap();
    let cursor = Arc::new(AtomicUsize::new(1));
    let journal = Journal::open(
        &db,
        &id,
        &turn,
        "workspace",
        &ChatRequestOptions::default(),
        &[],
        0,
        cursor.clone(),
        &msgs[..1],
    )
    .unwrap();
    JOURNAL.scope(journal,async {
        let job=Restart{conversation:id.clone(),turn:turn.clone(),user:user.id.clone(),calls:0,attempt:0,slots:Arc::new(tokio::sync::Semaphore::new(1))};
        checkpoint_dispatch(&id,"read_file",&json!({"path":"incoming.txt","wait_ms":15000})).unwrap();
        let p=pending_read(&db,&job).unwrap();
        assert_eq!(p["path"],"incoming.txt");
        assert!((1..=15000).contains(&p["wait_ms"].as_u64().unwrap()));
        checkpoint_dispatch(&id,"read_file",&p).unwrap();
        assert_eq!(pending_read(&db,&job).unwrap()["_wait_until_ms"],p["_wait_until_ms"]);
        checkpoint_dispatch(&id,"read_file",&json!({"path":"next.txt","wait_ms":43_200_000})).unwrap();
        let long=pending_read(&db,&job).unwrap();
        assert!(long["wait_ms"].as_u64().unwrap()>11*3_600_000);
        checkpoint_dispatch(&id,"read_file",&long).unwrap();
        assert_eq!(pending_read(&db,&job).unwrap()["_wait_until_ms"],long["_wait_until_ms"]);
        for tool in ["software_sessions", "software_observe"] {
            checkpoint_dispatch(&id,tool,&json!({})).unwrap();
            assert!(resumable_boundary(&db,&turn,true));
        }
        db.conn().execute_batch("CREATE TRIGGER reject_cursor BEFORE UPDATE OF completed_calls ON chat_restart BEGIN SELECT RAISE(ABORT,'simulated interruption'); END;").unwrap();
        assert!(checkpoint_turn(&id,&msgs).is_err());
        assert!(pending_read(&db,&job).is_some());
        assert_eq!(db.load_chat_messages(&id).unwrap().len(),1);
        assert_eq!(cursor.load(Ordering::Relaxed),1);
        assert!(!resumable_boundary(&db,&turn,false));
        db.conn().execute_batch("DROP TRIGGER reject_cursor").unwrap();
        checkpoint_turn(&id,&msgs).unwrap();
        assert!(pending_read(&db,&job).is_none());
        assert_eq!(db.load_chat_messages(&id).unwrap().len(),3);
        assert!(resumable_boundary(&db,&turn,false));
        checkpoint_dispatch(&id,"software_control",&json!({})).unwrap();
        assert!(!resumable_boundary(&db,&turn,true));
    }).await;
}

#[tokio::test]
async fn interrupted_wait_survives_two_restarts_and_stop_removes_job() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    init(&db).unwrap();
    let id = db.create_conversation("queue").unwrap().id;
    let history: Vec<ChatMessage> =
        serde_json::from_value(json!([{"role":"user","content":"运行测试"}])).unwrap();
    let user = MessageRow::from_chat_message(&id, &history[0], 1).unwrap();
    let turn = db.accept_conversation_turn(&user).unwrap();
    let job = Restart {
        conversation: id.clone(),
        turn: turn.clone(),
        user: user.id,
        calls: 0,
        attempt: 0,
        slots: Arc::new(tokio::sync::Semaphore::new(1)),
    };
    let reopen = || {
        Journal::open(
            &db,
            &id,
            &turn,
            "workspace",
            &ChatRequestOptions::default(),
            &[],
            0,
            Arc::new(AtomicUsize::new(1)),
            &history,
        )
        .unwrap()
    };
    let options = || {
        db.conn()
            .query_row(
                "SELECT options FROM chat_restart WHERE turn_id=?1",
                [&turn],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
    };
    reopen();
    schedule(&db, &turn, 3, std::time::Duration::from_secs(60)).unwrap();
    let saved = options();
    for _ in 0..2 {
        db.interrupt_running_conversations().unwrap();
        check(&db, "workspace", &job, &history, Some(0)).unwrap();
        activate(&db, &job).unwrap();
        reopen();
        assert_eq!(options(), saved);
        assert!(!cancel_pending(&db, &id, "workspace").unwrap());
    }
    db.set_conversation_run_status(&id, ConversationRunStatus::Interrupted, None)
        .unwrap();
    assert!(!cancel_pending(&db, &id, "different").unwrap());
    assert!(cancel_pending(&db, &id, "workspace").unwrap());
    assert!(!cancel_pending(&db, &id, "workspace").unwrap());
    assert!(activate(&db, &job).is_err());
    assert!(schedule(&db, &turn, 4, std::time::Duration::from_secs(120)).is_err());
    assert_eq!(
        db.conversation_run_status(&id).unwrap(),
        Some(ConversationRunStatus::Cancelled)
    );
    assert_eq!(db.conversation_turns(&id).unwrap().len(), 1);
}

#[tokio::test]
async fn restart_reuses_same_turn_and_never_repeats_prior_write() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    init(&db).unwrap();
    let id = db.create_conversation("recover").unwrap().id;
    let msgs:Vec<ChatMessage>=serde_json::from_value(json!([
        {"role":"user","content":"创建文件后读取内容"},
        {"role":"assistant","tool_calls":[{"id":"a","type":"function","function":{"name":"write_file","arguments":"{\"path\":\"a\"}"}}]},
        {"role":"tool","tool_call_id":"a","name":"write_file","content":"已写入"}
    ])).unwrap();
    let user = MessageRow::from_chat_message(&id, &msgs[0], 1).unwrap();
    let turn = db.accept_conversation_turn(&user).unwrap();
    let job = Restart {
        conversation: id.clone(),
        turn: turn.clone(),
        user: user.id,
        calls: 1,
        attempt: 0,
        slots: Arc::new(tokio::sync::Semaphore::new(1)),
    };
    let opts = ChatRequestOptions::default();
    let cursor = Arc::new(AtomicUsize::new(0));
    let make = |history: &[ChatMessage]| {
        Journal::open(
            &db,
            &id,
            &turn,
            "root",
            &opts,
            &[],
            0,
            cursor.clone(),
            history,
        )
        .unwrap()
    };
    JOURNAL
        .scope(make(&msgs[..1]), async {
            checkpoint_dispatch(&id, "write_file", &json!({"path":"a"})).unwrap();
            assert!(checkpoint_turn(&id, &msgs[..2]).is_ok());
            let armed: bool = db
                .conn()
                .query_row("SELECT armed FROM chat_restart", [], |r| r.get(0))
                .unwrap();
            assert!(!armed);
            checkpoint_turn(&id, &msgs).unwrap();
            checkpoint_turn(&id, &msgs).unwrap();
        })
        .await;
    assert!(resumable_boundary(&db, &turn, false));
    schedule(&db, &turn, 2, std::time::Duration::from_secs(20)).unwrap();
    db.interrupt_running_conversations().unwrap();
    assert!(!resumable_boundary(&db, &turn, true));
    let (history, start) = db.load_chat_history(&id).unwrap();
    assert_eq!(history.len(), 3);
    assert!(check(&db, "other", &job, &history, start).is_err());
    check(&db, "root", &job, &history, start).unwrap();
    assert!(bound(&db, &job, "root", &[]));
    assert!(!bound(&db, &job, "root", &["unbound".into()]));
    activate(&db, &job).unwrap();
    assert!(activate(&db, &job).is_err());
    JOURNAL
        .scope(make(&history), async {
            let meta: String = db
                .conn()
                .query_row("SELECT options FROM chat_restart", [], |row| row.get(0))
                .unwrap();
            let saved: serde_json::Value = serde_json::from_str(&meta).unwrap();
            assert_eq!(saved["retry_attempt"], 2);
            assert!(saved["retry_at"].as_i64().unwrap() > chrono::Utc::now().timestamp_millis());
            assert!(checkpoint_dispatch(&id, "write_file", &json!({"path":"a"})).is_err());
            assert!(checkpoint_dispatch(&id, "read_file", &json!({"path":"a"})).is_ok());
        })
        .await;
    db.set_conversation_run_status(&id, ConversationRunStatus::Cancelled, None)
        .unwrap();
    assert!(check(&db, "root", &job, &history, start).is_err());
    assert_eq!(db.conversation_turns(&id).unwrap().len(), 1);
}
