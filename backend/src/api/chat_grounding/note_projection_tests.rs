use super::*;

fn answer(text: &str) -> ChatMessage {
    ChatMessage {
        role: "assistant".into(),
        reasoning_content: Some("旧推理".into()),
        ..ChatMessage::user(text)
    }
}

#[test]
fn narrow_lookup_drops_the_previous_task_and_long_history() {
    let old = vec![
        ChatMessage::user("无关的英语练习"),
        answer("其他材料"),
        ChatMessage::user("综合全部同步注释，列出每条核对码，再计算甲组流量"),
        answer(&"旧注释正文".repeat(5_000)),
    ];
    for text in ["那第九条呢？", "第201条的结论呢", "只说时长"] {
        let mut projection = old.clone();
        assert!(focus_note_history(&mut projection, text).contains("点名条目"));
        assert!(projection.is_empty());
    }
    assert_eq!(old[1].content.as_deref(), Some("其他材料"));
}

#[test]
fn dependent_followup_keeps_goal_and_temporary_condition_only() {
    let mut history = vec![
        ChatMessage::user("无关问题"),
        answer("无关内容"),
        ChatMessage::user("综合全部同步注释，求甲组累计注水量"),
        answer("已过时的速率"),
        ChatMessage::user("那如果改成 6 分钟呢？"),
        answer("临时计算的旧回答"),
    ];
    assert!(focus_note_history(&mut history, "再算一次").contains("本轮追问"));
    assert_eq!(history.len(), 1);
    let text = history[0].content.as_deref().unwrap();
    assert!(text.contains("甲组") && text.contains("6 分钟"));
    assert!(!text.contains("无关") && !text.contains("旧回答") && !text.contains("旧推理"));
}

#[test]
fn further_explanation_keeps_the_subset_and_new_positions_use_the_original_list() {
    let mut history = vec![
        ChatMessage::user("根据所有同步注释帮我总结"),
        ChatMessage::user("第201条呢？"),
    ];
    assert_eq!(
        super::selected_query("为什么？", &history),
        "第201条同步注释"
    );
    assert_eq!(
        super::selected_query("第317条呢？", &history),
        "第317条同步注释"
    );
    focus_note_history(&mut history, "为什么？");
    assert!(history.is_empty());
}

#[test]
fn explicit_source_keeps_plain_lesson_and_omits_prior_note_answers() {
    let mut history = vec![
        ChatMessage::user("解释单位"),
        answer("每分钟注入三升水"),
        ChatMessage::user("刚才同步的注释是什么？"),
        answer("过期的注释"),
    ];
    focus_note_history(&mut history, "结合原文解释我的注释");
    assert_eq!(history.len(), 2);
    assert_eq!(history[1].content.as_deref(), Some("每分钟注入三升水"));
    assert!(history[1].reasoning_content.is_none());
}
