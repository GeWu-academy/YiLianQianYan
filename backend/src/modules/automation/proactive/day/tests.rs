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

#[test]
fn linked_dates_promote_only_on_the_planned_day_and_retain_completion() {
    let mut b = book(vec![]);
    let initial = serde_json::json!([linked_row(1, "2026-12-15"), linked_row(2, "2027-01-02")]);
    b.apply(entries(initial.clone()), 500, 0, &[]).unwrap();
    assert_eq!(b.plan.items.len(), 1);
    assert_eq!(b.plan.upcoming.len(), 1);
    assert_eq!(b.summary().pending, 1);
    assert!(b.apply(entries(initial), 500, 0, &[]).is_err());
    let item = b.plan.items[0].id.clone();
    b.apply(
        Edit {
            action: "finish".into(),
            id: item,
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    assert!(b.rollover("2026-12-28".parse().unwrap(), 480));
    assert!(b.plan.items.is_empty());
    assert_eq!(b.completed_links.len(), 1);
    assert!(b
        .apply(
            entries(serde_json::json!([linked_row(1, "2027-01-01")])),
            500,
            0,
            &[]
        )
        .is_err());
    assert!(b.rollover("2027-01-02".parse().unwrap(), 480));
    assert_eq!(b.plan.items[0].title, "事项2");
    assert!(b.plan.upcoming.is_empty());
    b.rollover("2027-01-03".parse().unwrap(), 480);
    assert!(b.plan.items[0].urgent);
}
#[test]
fn linked_batch_is_atomic_editable_and_undoable() {
    let mut b = book(vec![]);
    for date in ["2026-12-14", "2027-01-04", "2026-02-29"] {
        assert!(b
            .apply(
                entries(serde_json::json!([
                    linked_row(1, "2026-12-18"),
                    linked_row(2, date)
                ])),
                500,
                0,
                &[]
            )
            .is_err());
        assert!(b.plan.upcoming.is_empty());
    }
    b.apply(
        entries(serde_json::json!([linked_row(1, "2026-12-18")])),
        500,
        0,
        &[],
    )
    .unwrap();
    let id = b.plan.upcoming[0].id.clone();
    b.apply(
        Edit {
            action: "reschedule".into(),
            id: id.clone(),
            minutes: 20,
            title: "复习".into(),
            planned: Some(b.date.clone()),
            deadline: Some("2027-01-02".into()),
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    assert_eq!(b.plan.items[0].id, id);
    assert!(b.plan.upcoming.is_empty());
    b.apply(
        Edit {
            action: "undo".into(),
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    assert_eq!(b.plan.upcoming[0].id, id);
    assert!(b.plan.items.is_empty());
}
#[tokio::test]
async fn no_import_from_nonexistent_reply() {
    let (_dir, server) = super::super::tests::fixture();
    let mut request = entries(serde_json::json!([linked_row(1, "2026-12-24")]));
    let base = run(&server, None).await.unwrap();
    request.revision = Some(base.revision);
    assert!(run(&server, Some(request)).await.is_err());
}

#[test]
fn continuous_task_refuses_fragmented_hour_but_can_split_by_request() {
    let mut b = book(vec![item("report", 50)]);
    b.prefs.lunch = 570;
    b.prefs.end = 840;
    let (slots, msg, _, _) = schedule::build(&b);
    assert!(slots[0].start.is_none());
    assert!(msg.contains("协调"));
    b.plan.items[0].split = true;
    let (slots, _, _, _) = schedule::build(&b);
    assert_eq!(slots.len(), 2);
    assert_eq!(slots[0].end, Some(570));
    assert_eq!(slots[1].end, Some(830));
}
#[test]
fn fixed_windows_deadlines_and_prerequisites_are_respected() {
    let mut a = item("提交", 20);
    a.due = Some(640);
    a.after = Some("签字".into());
    let mut call = item("会议", 30);
    call.at = Some(570);
    let b = book(vec![item("写文档", 60), a, call, item("签字", 30)]);
    let (v, _, _, _) = schedule::build(&b);
    assert_eq!(
        v.iter()
            .map(|s| (s.id.as_str(), s.start))
            .collect::<Vec<_>>(),
        vec![
            ("签字", Some(540)),
            ("会议", Some(570)),
            ("提交", Some(600)),
            ("写文档", Some(620))
        ]
    );
    assert_eq!(v[2].end, Some(620));
}
#[test]
fn light_day_rollover_and_undo_preserve_confirmed_results() {
    let mut b = book(vec![item("写报告", 30), item("看书", 40)]);
    b.apply(
        Edit {
            action: "finish".into(),
            id: "写报告".into(),
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    b.apply(
        Edit {
            action: "light".into(),
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    assert!(schedule::build(&b).0[0].start.is_none());
    b.apply(
        Edit {
            action: "undo".into(),
            revision: Some(0),
            ..Default::default()
        },
        500,
        0,
        &[],
    )
    .unwrap();
    assert!(schedule::build(&b).0[0].start.is_some());
    assert_eq!(b.summary().done, 1);
    assert!(b.rollover("2026-12-16".parse().unwrap(), 470));
    assert_eq!(b.daily[0].done, 1);
    assert_eq!(b.plan.items.len(), 1);
    assert_eq!(b.plan.items[0].title, "看书");
}
#[test]
fn collisions_and_cycles_are_visible() {
    let mut a = item("a", 25);
    a.at = Some(540);
    let mut b = item("b", 25);
    b.at = Some(550);
    b.after = Some("a".into());
    let mut plan = book(vec![a, b]);
    assert!(schedule::build(&plan).0.iter().all(|s| s.issue.is_some()));
    assert!(plan
        .apply(
            Edit {
                action: "save".into(),
                title: "a".into(),
                id: "a".into(),
                minutes: 20,
                after: Some("b".into()),
                revision: Some(0),
                ..Default::default()
            },
            500,
            0,
            &[]
        )
        .is_err());
}
#[tokio::test]
async fn saved_plan_survives_reload_and_rejects_stale_edit() {
    let (_dir, server) = super::super::tests::fixture();
    let base = run(&server, None).await.unwrap();
    let write = || Edit {
        action: "save".into(),
        title: "今天的报告".into(),
        minutes: 45,
        revision: Some(base.revision),
        ..Default::default()
    };
    run(&server, Some(write())).await.unwrap();
    assert!(run(&server, Some(write())).await.is_err());
    let v = run(&server, None).await.unwrap();
    assert_eq!(v.plan.items[0].title, "今天的报告");
}

#[tokio::test]
async fn schedule_preview_is_read_only_and_revision_checked() {
    let (_dir, server) = super::super::tests::fixture();
    let before = run(&server, None).await.unwrap();
    let edit = |revision| Edit {
        action: "save".into(),
        title: "试排会议".into(),
        minutes: 25,
        preview: true,
        revision: Some(revision),
        ..Default::default()
    };
    let preview = run(&server, Some(edit(before.revision))).await.unwrap();
    assert_eq!(preview.revision, before.revision);
    assert!(preview.plan.items.iter().any(|i| i.title == "试排会议"));
    assert!(run(&server, Some(edit(before.revision + 1))).await.is_err());
    let after = run(&server, None).await.unwrap();
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.undo, before.undo);
    assert!(!after.plan.items.iter().any(|i| i.title == "试排会议"));
}

#[test]
fn preserving_other_slots_is_temporary_and_reversible() {
    let mut original = book(vec![item("报告", 30), item("复习", 60)]);
    original.anchor = 540;
    let mut kept = original.clone();
    let edit = |keep_schedule| Edit {
        action: "save".into(),
        id: "报告".into(),
        title: "报告".into(),
        minutes: 60,
        keep_schedule,
        revision: Some(0),
        ..Default::default()
    };
    let first = |b: &Book, key: &str| {
        schedule::build(b)
            .0
            .into_iter()
            .find(|s| s.id == key)
            .unwrap()
            .start
    };
    original.apply(edit(false), 550, 0, &[]).unwrap();
    assert_eq!(first(&original, "复习"), Some(610));
    kept.apply(edit(true), 550, 0, &[]).unwrap();
    assert_eq!(first(&kept, "复习"), Some(570));
    assert_eq!(first(&kept, "报告"), Some(630));
    assert!(kept.plan.items[1].at.is_none());
    let mut reload: Book = serde_json::from_str(&serde_json::to_string(&kept).unwrap()).unwrap();
    assert_eq!(first(&reload, "复习"), Some(570));
    reload
        .apply(
            Edit {
                action: "replan".into(),
                revision: Some(0),
                ..Default::default()
            },
            550,
            0,
            &[],
        )
        .unwrap();
    assert_eq!(first(&reload, "复习"), Some(610));
    kept.apply(
        Edit {
            action: "undo".into(),
            revision: Some(0),
            ..Default::default()
        },
        660,
        0,
        &[],
    )
    .unwrap();
    assert_eq!(first(&kept, "报告"), Some(540));
    assert_eq!(first(&kept, "复习"), Some(570));
    let mut collision = edit(true);
    collision.at = Some(550);
    assert!(kept.apply(collision, 550, 0, &[]).is_err());
}
#[tokio::test]
async fn contextual_correction_preserves_id_and_unmentioned_fields_and_undo() {
    use crate::tools::schedule_todo::{candidates, contextual_request, verified};
    use serde_json::json;
    let (_dir, server) = super::super::tests::fixture();
    let a = server.db.create_conversation("排期").unwrap().id;
    let b = server.db.create_conversation("另一个话题").unwrap().id;
    let msg = crate::db::MessageRow::from_chat_message(
        &a,
        &crate::integrations::llm::types::ChatMessage::user("先记录这次评审"),
        now(),
    )
    .unwrap();
    server.db.add_message(&msg).unwrap();
    let day = chrono::Local::now().date_naive();
    let date = (day + chrono::Duration::days(3)).to_string();
    let next = (day + chrono::Duration::days(5)).to_string();
    let created = upsert_chat_todo(&server, &a, "项目评审 · 14:00–15:00 · 302", &date, &[780])
        .await
        .unwrap();
    let prior = candidates(&server, &a).pop().unwrap();
    let patch = json!({"id":created["id"],"date":next});
    let args = contextual_request(&server, &a, "推迟两天", &patch).unwrap();
    assert_eq!(args["title"], prior["title"]);
    assert_eq!(args["reminders"], json!([780]));
    assert_eq!(args["date"], next);
    assert!(candidates(&server, &b).is_empty());
    assert!(correct_chat_todo(&server, &b, &prior, &args).await.is_err());
    let saved = correct_chat_todo(&server, &a, &prior, &args).await.unwrap();
    assert!(verified(&args, &saved));
    assert_eq!(saved["id"], created["id"]);
    assert_eq!(saved["chat"], created["chat"]);
    assert!(correct_chat_todo(&server, &a, &prior, &args).await.is_err());
    let refreshed = candidates(&server, &a);
    assert_eq!(refreshed.len(), 1);
    let revision = saved["revision"].as_u64();
    let unchanged = correct_chat_todo(&server, &a, &refreshed[0], &args)
        .await
        .unwrap();
    assert_eq!(unchanged["changed"], false);
    assert_eq!(unchanged["revision"].as_u64(), revision);
    let undone = run(
        &server,
        Some(Edit {
            action: "undo".into(),
            revision,
            ..Default::default()
        }),
    )
    .await
    .unwrap();
    assert_eq!(undone.plan.upcoming.len(), 1);
    assert_eq!(undone.plan.upcoming[0].date, date);
    let clear = json!({"id":created["id"],"reminders":[],"title":"项目评审 · 16:00–17:00 · 车间"});
    let args = contextual_request(&server, &a, "调整时间地点，取消提醒", &clear).unwrap();
    let saved = correct_chat_todo(&server, &a, &prior, &args).await.unwrap();
    assert!(verified(&args, &saved));
    assert_eq!(saved["reminders"], json!([]));
    assert_eq!(saved["title"], clear["title"]);
    assert_eq!(saved["date"], date);
}
