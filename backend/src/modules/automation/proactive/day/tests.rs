use super::*;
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
