use super::*;

const TASK: &str = "加个日程，今天白天需要自检下工程实践，并把所有任务均完成下";
const REMINDERS: &str = "上午10点和下午3点各提醒下";
const CONFIRM: &str = "加入到待办事上面去啊";
fn today() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()
}

#[test]
fn dated_note_and_date_only_replies_keep_the_subject_without_an_invented_time() {
    let sun = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
    let note = "记一下，下周3考计算机网络";
    let add = "记到待办事项去";
    let later = "只知道日期，时间不确定";
    assert!(is_note(note) && dated_note(note) && may_schedule(later));
    let mut entry = AgendaIntent {
        title: "考计算机网络".into(),
        date: "2026-12-23".into(),
        reminders: vec![],
    };
    assert_eq!(agenda_intent(note, &[], sun), Some(entry.clone()));
    assert_eq!(with_answer(entry.clone(), later, sun), Some(entry.clone()));
    assert!(with_answer(entry.clone(), "不加了", sun).is_none());
    assert!(with_answer(entry.clone(), "明天上午八点", sun).is_none());
    assert_eq!(agenda_intent(add, &[note], sun), Some(entry.clone()));
    assert_eq!(agenda_intent(later, &[note, add], sun), Some(entry.clone()));
    entry.reminders.push(540);
    assert_eq!(
        agenda_intent("当天上午九点提醒我", &[note, add, later], sun),
        Some(entry)
    );
    assert!(agenda_intent(later, &[], sun).is_none());
    assert!(agenda_intent(later, &[note, "换个话题"], sun).is_none());
}

#[test]
fn pauses_across_midnight_do_not_shift_a_weekday_or_turn_a_reference_into_a_title() {
    let sun = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
    let mon = sun.succ_opt().unwrap();
    let note = "记一下，下周3考计算机网络";
    let add = "记到待办事项去";
    assert_eq!(
        dated_intent(add, [(note, sun)].into_iter(), mon)
            .unwrap()
            .date,
        "2026-12-23"
    );
    assert_eq!(
        dated_intent(
            "只知道日期，时间不确定",
            [(note, sun), (add, mon)].into_iter(),
            mon
        )
        .unwrap()
        .date,
        "2026-12-23"
    );
    assert_eq!(agenda_intent(note, &[], mon).unwrap().date, "2026-12-30");
    assert!(agenda_intent("当天上午九点提醒我", &[], mon).is_none());
    assert!(agenda_intent("记一下，下周三交报告，时间不确定", &[], mon)
        .unwrap()
        .reminders
        .is_empty());
    assert_eq!(
        agenda_intent("记到待办去", &["下周三上午开会"], mon)
            .unwrap()
            .title,
        "上午 · 开会"
    );
    assert!(agenda_intent("只知道日期，时间不确定", &["下周三上午开会"], mon).is_none());
    assert!(agenda_intent("明天交卷", &[], mon).is_none());
    assert!(agenda_intent("记一下，明天考试成绩查询方法", &[], mon).is_none());
    assert!(agenda_intent("添加待办，明天下午三点或五点开会", &[], mon).is_none());
    assert!(agenda_intent("记一下，下周三考虑换手机", &[], mon).is_none());
    assert!(
        agenda_intent("记一下，明天考试时间还没定", &[], mon)
            .unwrap()
            .title
            == "考试"
    );
}

#[test]
fn calendar_dates_and_weekdays_share_the_same_deadline_rules() {
    let fri = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
    for msg in [
        "新增待办，下周三交报告",
        "添加待办 下星期三交报告",
        "记录到待办里，下礼拜3交报告",
        "把12月23日（周三）交报告加入待办",
        "记一下，12月23号交报告",
        "添加待办，2026-12-23 交报告",
        "帮我记一下，下周3交报告，时间待定",
    ] {
        let task = agenda_intent(msg, &[], fri).expect(msg);
        assert_eq!(task.title, "交报告", "{msg}");
        assert_eq!(task.date, "2026-12-23", "{msg}");
        assert!(task.reminders.is_empty());
    }
    for (msg, date) in [
        ("添加待办，本周日读书", "2027-01-03"),
        ("加个日程，下周1归还钥匙", "2027-01-04"),
        ("添加待办，1月3日取快递", "2027-01-03"),
        ("提醒我星期六取快递", "2027-01-02"),
    ] {
        assert_eq!(agenda_intent(msg, &[], today()).expect(msg).date, date);
    }
    assert_eq!(
        agenda_intent("下周五早上十点提醒我开会", &[], fri)
            .unwrap()
            .reminders,
        vec![600]
    );
    for msg in [
        "记一下，我喜欢简短回答",
        "记一下，明天的天气怎么样？",
        "记一下，周三是我的休息日",
        "加入待办，下周八考试",
        "下周一和下周二提醒我读书",
        "明天或后天添加待办交报告",
        "添加待办 2026-02-29 考试",
        "添加待办，12月23日（周四）考试",
        "每周三提醒我开会",
        "不要把下周三考试加到待办",
        "记一下，下周三考试，不要加到待办",
        "添加待办 12月31日到1月2日考试",
        "添加待办 下周考试",
        "给我举例怎么把下周三记到待办里",
    ] {
        assert!(agenda_intent(msg, &[], fri).is_none(), "{msg}");
    }
}

#[test]
fn keeps_one_subject_and_resolves_two_times() {
    let mut first = agenda_intent(TASK, &[], today()).unwrap();
    assert_eq!(first.title, "自检工程实践，并完成所有任务");
    assert_eq!(first.date, "2026-12-31");
    assert!(first.reminders.is_empty());
    first.reminders = vec![600, 900];
    assert_eq!(
        agenda_intent(REMINDERS, &[TASK], today()),
        Some(first.clone())
    );
    assert_eq!(
        agenda_intent(CONFIRM, &[TASK, REMINDERS], today()),
        Some(first)
    );
}

#[test]
fn flexible_times_stay_flexible_and_followups_keep_the_same_task() {
    for action in [
        "加个日程",
        "给今天新建一条待办",
        "加入今日计划",
        "添加一个待办事项",
    ] {
        for window in ["下午", "晚上", "下午或晚上", "上午或者下午"] {
            let msg = format!("{action}，今天{window}需要检查设备");
            let task = agenda_intent(&msg, &[], today()).unwrap();
            assert_eq!(task.title, format!("{window} · 检查设备"));
            assert!(task.reminders.is_empty());
            let later = agenda_intent("下午三点再提醒我", &[&msg], today()).unwrap();
            assert_eq!(later.title, task.title);
            assert_eq!(later.reminders, vec![900]);
        }
    }
    for (text, title) in [
        ("给明天新建一条待办：归还图书", "归还图书"),
        ("提醒我明天取快递", "取快递"),
        ("把改稿放到明天的待办里", "改稿"),
    ] {
        let task = agenda_intent(text, &[], today()).unwrap();
        assert_eq!(task.title, title);
        assert_eq!(task.date, "2027-01-01");
        assert!(task.reminders.is_empty());
    }
}

#[test]
fn one_turn_and_followup_dates() {
    let one = "明天下午三点和上午十点、10:00 各提醒我提交报告";
    let mut task = agenda_intent(one, &[], today()).unwrap();
    assert_eq!(task.date, "2027-01-01");
    assert_eq!(task.title, "提交报告");
    assert_eq!(task.reminders, vec![600, 900]);
    task.reminders = vec![570, 935];
    assert_eq!(
        agenda_intent("上午九点半与15:35提醒我", &[one], today()),
        Some(task)
    );
}

#[test]
fn followup_uses_one_event_and_keeps_its_interval_and_place() {
    let original="习近平新时代中国特色社会主义思想概论\t期末考试\t2027-01-11\t14:30~16:30\tH4404\n记一下，习概在1月11号下午考试，地点在h4404";
    let later = "同时记到待办事项去";
    let day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    for follow in [
        later,
        "也加到待办",
        "把这条也加入待办事项",
        "顺便帮我加入日程",
    ] {
        let x = agenda_intent(follow, &[original], day).unwrap();
        assert_eq!(
            x.title,
            "习近平新时代中国特色社会主义思想概论期末考试 · 14:30–16:30 · H4404"
        );
        assert_eq!(x.date, "2027-01-11");
        assert!(x.reminders.is_empty());
        assert!(agenda_intent(follow, &[], day).is_none());
        assert!(agenda_intent(follow, &[original, "换个话题"], day).is_none());
    }
    let other = "研发例会\t2027-03-02\t09:10–10:20\tA12";
    assert_eq!(
        agenda_intent(later, &[other], day).unwrap().title,
        "研发例会 · 09:10–10:20 · A12"
    );
    assert!(agenda_intent(later, &[&format!("{original}\n{other}")], day).is_none());
    assert!(agenda_intent(
        later,
        &["约谈 2027-02-25 09:00~10:00\n记一下，2月26号约谈"],
        day
    )
    .is_none());
    let new_task = agenda_intent("同时记到待办事项去，明天买书", &[original], day).unwrap();
    assert_eq!(new_task.date, "2026-12-23");
    assert_eq!(new_task.title, "买书");
}

#[test]
fn no_writes_for_discussion_or_unresolved_references() {
    for text in [
        "写进工作空间里的文件",
        "今天别提醒我",
        "不要加个日程",
        "待办依然不会自动添加，你到底测试了什么",
        "假设我想添加一条待办",
        "明天下午加一个待办",
        "我想知道怎样加日程",
        "明天添加待办的功能怎么用",
        "怎么添加待办",
        "你上次说提醒我交报告",
        "用户反馈：上午十点提醒我开会",
        "新建本轮待办清单",
        "明天25:00提醒我开会",
    ] {
        assert_eq!(agenda_intent(text, &[TASK], today()), None, "{text}");
    }
    assert!(agenda_intent(CONFIRM, &[], today()).is_none());
    assert!(agenda_intent(REMINDERS, &[TASK, "打开知乎"], today()).is_none());
}
