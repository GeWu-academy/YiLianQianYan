use super::*;

#[tokio::test]
async fn chat_deadline_merges_reminders_once_and_preserves_slots_and_undo() {
    let (_dir, server) = super::super::tests::fixture();
    let conversation = server.db.create_conversation("提醒").unwrap().id;
    let source = crate::db::MessageRow::from_chat_message(
        &conversation,
        &crate::integrations::llm::types::ChatMessage::user("明天交报告"),
        now(),
    )
    .unwrap();
    server.db.add_message(&source).unwrap();
    let day = run(&server, None).await.unwrap();
    let before = run(
        &server,
        Some(Edit {
            action: "save".into(),
            revision: Some(day.revision),
            title: "本日约定".into(),
            at: Some(840),
            minutes: 30,
            ..Default::default()
        }),
    )
    .await
    .unwrap();
    let date = "2040-05-06";
    let created = upsert_chat_todo(&server, &conversation, " 交报告 ", date, &[900, 540, 900])
        .await
        .unwrap();
    assert_eq!(created["created"], true);
    assert_eq!(created["changed"], true);
    assert_eq!(created["chat"]["message_id"], source.id);
    assert_eq!(created["revision"], before.revision + 1);
    assert_eq!(created["reminders"], serde_json::json!([540, 900]));
    let merged = upsert_chat_todo(&server, &conversation, "交报告", date, &[900, 720])
        .await
        .unwrap();
    assert_eq!(merged["id"], created["id"]);
    assert_eq!(merged["created"], false);
    assert_eq!(merged["changed"], true);
    assert_eq!(merged["reminders"], serde_json::json!([540, 720, 900]));
    let duplicate = upsert_chat_todo(&server, &conversation, "交报告", date, &[720, 540, 720])
        .await
        .unwrap();
    assert_eq!(duplicate["changed"], false);
    assert_eq!(duplicate["revision"], merged["revision"]);
    assert!(
        upsert_chat_todo(&server, &conversation, "交报告", date, &[0, 1, 2, 3, 4, 5])
            .await
            .is_err()
    );
    let saved = run(&server, None).await.unwrap();
    assert_eq!(saved.revision, before.revision + 2);
    assert_eq!(saved.plan.upcoming.len(), 1);
    let todo = &saved.plan.upcoming[0];
    assert!(todo.deadline_only && todo.minutes == 0 && todo.at.is_none());
    assert_eq!(
        serde_json::json!(saved.agenda),
        serde_json::json!(before.agenda)
    );
    let undone = run(
        &server,
        Some(Edit {
            action: "undo".into(),
            revision: Some(saved.revision),
            ..Default::default()
        }),
    )
    .await
    .unwrap();
    assert_eq!(undone.plan.upcoming[0].reminders, vec![540, 900]);
    assert_eq!(
        serde_json::json!(undone.agenda),
        serde_json::json!(before.agenda)
    );
}

#[tokio::test]
async fn chat_deadline_separates_conversations_dates_and_completed_items() {
    let (_dir, server) = super::super::tests::fixture();
    let a = server.db.create_conversation("第一组").unwrap().id;
    let b = server.db.create_conversation("第二组").unwrap().id;
    let date = "2040-05-06";
    let (left, right) = tokio::join!(
        upsert_chat_todo(&server, &a, "归档", date, &[10]),
        upsert_chat_todo(&server, &a, "归档", date, &[22]),
    );
    let first = left.unwrap();
    assert_eq!(first["id"], right.unwrap()["id"]);
    assert_eq!(
        upsert_chat_todo(&server, &a, "归档", date, &[])
            .await
            .unwrap()["reminders"],
        serde_json::json!([10, 22])
    );
    assert_ne!(
        first["id"],
        upsert_chat_todo(&server, &b, "归档", date, &[])
            .await
            .unwrap()["id"]
    );
    assert_ne!(
        first["id"],
        upsert_chat_todo(&server, &a, "归档", "2040-05-07", &[])
            .await
            .unwrap()["id"]
    );
    let saved = run(&server, None).await.unwrap();
    assert_eq!(saved.plan.upcoming.len(), 3);
    let done = run(
        &server,
        Some(Edit {
            action: "finish".into(),
            id: first["id"].as_str().unwrap().into(),
            revision: Some(saved.revision),
            ..Default::default()
        }),
    )
    .await
    .unwrap();
    assert_eq!(done.plan.upcoming.len(), 2);
    assert!(done.plan.items[0].completed.is_some());
    let again = upsert_chat_todo(&server, &a, "归档", date, &[35])
        .await
        .unwrap();
    assert_ne!(first["id"], again["id"]);
    assert_eq!(again["reminders"], serde_json::json!([35]));
}

#[test]
fn deadline_edits_distinguish_omitted_replaced_and_cleared_reminders() {
    let legacy = serde_json::to_value(item("旧事项", 0)).unwrap();
    assert!(legacy.get("reminders").is_none());
    assert!(serde_json::from_value::<Item>(legacy)
        .unwrap()
        .reminders
        .is_empty());
    let mut b = book(vec![]);
    let draft = |reminders| Edit {
        action: "deadline".into(),
        title: "交报告".into(),
        revision: Some(0),
        deadline: Some("2026-12-17".into()),
        reminders,
        ..Default::default()
    };
    for bad in [vec![1440], (0..9).collect()] {
        assert!(b.apply(draft(Some(bad)), 600, 0, &[]).is_err());
    }
    b.apply(draft(Some(vec![1439, 0, 0])), 600, 0, &[]).unwrap();
    let id = b.plan.upcoming[0].id.clone();
    let change = |times| Edit {
        action: "reschedule".into(),
        id: id.clone(),
        title: "提交报告".into(),
        ..draft(times)
    };
    b.apply(change(None), 600, 0, &[]).unwrap();
    assert_eq!(b.plan.upcoming[0].reminders, vec![0, 1439]);
    b.apply(change(Some(vec![])), 600, 0, &[]).unwrap();
    assert!(b.plan.upcoming[0].reminders.is_empty());
    b.apply(change(Some(vec![840])), 600, 0, &[]).unwrap();
    let scheduled = |times| Edit {
        planned: Some("2026-12-16".into()),
        minutes: 20,
        ..change(times)
    };
    assert!(b.apply(scheduled(Some(vec![50])), 600, 0, &[]).is_err());
    b.apply(scheduled(None), 600, 0, &[]).unwrap();
    assert!(!b.plan.upcoming[0].deadline_only);
    assert!(b.plan.upcoming[0].reminders.is_empty());
}

fn item(key: &str, minutes: u16) -> Item {
    Item {
        id: key.into(),
        title: key.into(),
        minutes,
        ..Default::default()
    }
}
fn book(items: Vec<Item>) -> Book {
    Book {
        plan: Plan {
            items,
            ..Default::default()
        },
        date: "2026-12-15".into(),
        ..Default::default()
    }
}
fn entries(value: serde_json::Value) -> Edit {
    serde_json::from_value(serde_json::json!({"action":"from_chat","entries":value,"revision":0}))
        .unwrap()
}
fn linked_row(row: u32, date: &str) -> serde_json::Value {
    serde_json::json!({"chat":{"conversation_id":"chat","message_id":"answer","row":row},"title":format!("事项{row}"),"minutes":30,"planned":date,"deadline":"2027-01-03"})
}
#[test]
fn deadlines_never_reserve_time_even_after_midnight() {
    let mut b = book(vec![item("已排期", 25)]);
    b.anchor = 540;
    let mut row = linked_row(1, "");
    row["minutes"] = 0.into();
    row["before"] = true.into();
    b.apply(entries(serde_json::json!([row])), 840, 0, &[])
        .unwrap();
    assert_eq!(b.anchor, 540);
    assert_eq!(schedule::build(&b).0.len(), 1);
    let id = b.plan.upcoming[0].id.clone();
    for date in ["2027-01-03", "2027-01-05"] {
        b.rollover(date.parse().unwrap(), 540);
        assert_eq!(b.plan.upcoming[0].id, id);
        assert!(b.plan.upcoming[0].before);
        assert_eq!(b.plan.upcoming[0].minutes, 0);
        assert_eq!(schedule::build(&b).0.len(), 1);
    }
    b.apply(
        Edit {
            action: "finish".into(),
            id,
            revision: Some(0),
            ..Default::default()
        },
        640,
        0,
        &[],
    )
    .unwrap();
    assert!(b.plan.upcoming.is_empty());
    assert_eq!(b.summary().done, 1);
    b.rollover("2027-01-06".parse().unwrap(), 540);
    assert_eq!(b.completed_links.len(), 1);
}

#[test]
fn existing_appointments_can_drop_their_slots_and_undo() {
    let mut b = book(vec![]);
    b.apply(
        entries(serde_json::json!([
            linked_row(1, "2026-12-18"),
            linked_row(2, "2026-12-24")
        ])),
        520,
        0,
        &[],
    )
    .unwrap();
    let ids = b.plan.upcoming.iter().map(|t| t.id.clone()).collect();
    b.apply(
        Edit {
            action: "deadlines_only".into(),
            ids,
            revision: Some(0),
            ..Default::default()
        },
        530,
        0,
        &[],
    )
    .unwrap();
    assert!(b
        .plan
        .upcoming
        .iter()
        .all(|t| t.deadline_only && t.date == "2027-01-03" && t.minutes == 0));
    b.apply(
        Edit {
            action: "undo".into(),
            revision: Some(0),
            ..Default::default()
        },
        530,
        0,
        &[],
    )
    .unwrap();
    assert_eq!(b.plan.upcoming[0].date, "2026-12-18");
    assert_eq!(b.plan.upcoming[1].minutes, 30);
}

#[path = "tests/scheduling.rs"]
mod scheduling;
