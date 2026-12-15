//! Ephemeral facts, rebuilt for every model request, including tool continuations.
use crate::integrations::llm::types::ChatMessage;
use chrono::{DateTime, Datelike, FixedOffset, Timelike};
fn render(at: DateTime<FixedOffset>) -> String {
    let date = at.date_naive();
    let weekday =
        ["一", "二", "三", "四", "五", "六", "日"][at.weekday().num_days_from_monday() as usize];
    let period = match at.hour() {
        0..=5 => "凌晨",
        6..=10 => "上午",
        11..=13 => "中午",
        14..=17 => "下午",
        _ => "晚上",
    };
    format!("【本轮设备实况】本地时间 {} 星期{weekday} {period} {}（UTC{}），昨天 {}，明天 {}。系统 {} / {}。相对日期按本机时间换算。历史消息、记忆和工具旧结果只反映当时的情况。回答当前状态前优先使用本轮可用工具核实，无法核实就说明哪些信息未知，不虚构已执行操作。",date,at.format("%H:%M:%S"),at.format("%:z"),date.pred_opt().unwrap_or(date),date.succ_opt().unwrap_or(date),std::env::consts::OS,std::env::consts::ARCH)
}
pub(crate) fn current() -> String {
    render(chrono::Local::now().fixed_offset())
}
pub(super) fn attach(messages: &mut Vec<ChatMessage>) {
    let clock = current();
    if let Some(first) = messages.first_mut().filter(|m| m.role == "system") {
        let body = first.content.get_or_insert_with(String::new);
        body.push_str("\n\n");
        body.push_str(&clock);
    } else {
        messages.insert(0, ChatMessage::system(clock));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clock_respects_local_date_rollover_and_offset() {
        let s = render(DateTime::parse_from_rfc3339("2026-12-31T23:59:58+08:00").unwrap());
        for part in [
            "星期四",
            "晚上",
            "23:59:58",
            "UTC+08:00",
            "明天 2027-01-01",
            "昨天 2026-12-30",
        ] {
            assert!(s.contains(part), "{}", s)
        }
        let s = render(DateTime::parse_from_rfc3339("2024-03-01T00:00:01-05:00").unwrap());
        assert!(s.contains("昨天 2024-02-29"));
    }
    #[test]
    fn does_not_edit_the_history_or_user_turn() {
        let original = vec![ChatMessage::system("rules"), ChatMessage::user("现在几点")];
        let mut projected = original.clone();
        attach(&mut projected);
        assert_eq!(original[0].content.as_deref(), Some("rules"));
        assert_eq!(projected[1].content, original[1].content);
        assert!(projected[0]
            .content
            .as_ref()
            .unwrap()
            .contains("本轮设备实况"));
    }
}
