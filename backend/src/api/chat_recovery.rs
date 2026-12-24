//! A continuation keeps the same conversation lock, model, cancellation and tool scope.
//! The canonical transcript doubles as a durable checkpoint. Never replay a tool batch.
use crate::{db::ConversationRunStatus, integrations::llm::types::ChatMessage};
use std::time::Duration;

/// The accepted user message is already durable before the first model request.
/// A supplement or an incomplete tool batch must not be silently discarded.
pub(super) fn clean_boundary(
    messages: &[ChatMessage],
    cursor: usize,
    start: Option<usize>,
) -> bool {
    messages
        .iter()
        .enumerate()
        .skip(cursor)
        .all(|(i, m)| m.role == "system" || (Some(i) == start && m.role == "user"))
}

pub(super) fn read_only_call(name: &str) -> bool {
    matches!(
        name,
        "software_sessions" | "software_observe" | "plan_steps"
    ) || (crate::interaction::chat_understanding::allows_read_tool(name)
        && !matches!(name, "ask_user" | "write_todos"))
}

fn resumable(turn: &[ChatMessage]) -> bool {
    turn.iter().filter(|m| m.role == "user").count() == 1
        && turn
            .iter()
            .flat_map(|m| m.tool_calls.iter().flatten())
            .all(|call| read_only_call(&call.function.name))
}

pub(super) fn resume_goal<'a>(
    input: &str,
    status: Option<ConversationRunStatus>,
    turn: &'a [ChatMessage],
) -> Option<&'a str> {
    if !matches!(
        status,
        Some(ConversationRunStatus::Failed | ConversationRunStatus::Interrupted)
    ) || !matches!(
        input.trim_end_matches(['。', '！', '!']),
        "继续" | "继续执行" | "接着做" | "继续上次任务"
    ) || !resumable(turn)
        || !turn.iter().any(|m| m.role == "tool")
    {
        return None;
    }
    turn.first()?.content.as_deref()
}

fn transient_model_error(error: &str) -> bool {
    let Some(detail) = error.strip_prefix("LLM调用失败:") else {
        return false;
    };
    let detail = detail.to_ascii_lowercase();
    [
        "timeout",
        "timed out",
        "connection reset",
        "error sending request",
        "connection refused",
        "connection closed",
        "stream closed before completion",
        "error decoding response body",
        "unexpected eof",
        "broken pipe",
        "dns error",
        "http 408",
        "http 429",
        "http 502",
        "http 503",
        "http 504",
    ]
    .iter()
    .any(|message| detail.contains(message))
}

// The next model request can be retried only at a committed tool boundary.
// A startup with no network may also be interrupted before the first observation.
pub(super) const RETRY_SECONDS: &[u64] = &[5, 20, 60, 120, 300, 600];

pub(super) fn background_delay(error: &str, attempt: usize) -> Option<Duration> {
    if !transient_model_error(error) {
        return None;
    }
    RETRY_SECONDS.get(attempt).copied().map(Duration::from_secs)
}

pub(super) fn delay(error: &str, turn: &[ChatMessage], attempt: usize) -> Option<Duration> {
    if attempt >= 2 || !resumable(turn) || !turn.iter().any(|m| m.role == "tool") {
        return None;
    }
    let transient = transient_model_error(error);
    if transient {
        return Some(Duration::from_secs([5, 20][attempt]));
    }
    // Only grant one fresh strategy after distinct observations, never another
    // full execution window for a repeated failed request or a user decision.
    if attempt == 0
        && (error.starts_with("目标未完成：") || error.starts_with("已达到本轮"))
        && !["登录", "权限", "审批", "用户确认", "验证码"]
            .iter()
            .any(|word| error.contains(word))
    {
        let results: std::collections::HashSet<_> = turn
            .iter()
            .rev()
            .filter(|m| m.role == "tool")
            .filter_map(|m| m.content.as_deref())
            .take(5)
            .collect();
        if results.len() >= 2 {
            return Some(Duration::from_secs(3));
        }
    }
    None
}

fn remaining(delay: Duration, wall_elapsed: Duration, active_elapsed: Duration) -> Duration {
    delay.saturating_sub(wall_elapsed.max(active_elapsed))
}

pub(super) async fn wait(cancel: &tokio_util::sync::CancellationToken, delay: Duration) -> bool {
    // Windows may suspend process timers while the machine sleeps. Check both
    // clocks so waking up does not incur a second full retry delay.
    let wall = std::time::SystemTime::now();
    let active = tokio::time::Instant::now();
    loop {
        let left = remaining(delay, wall.elapsed().unwrap_or_default(), active.elapsed());
        if left.is_zero() {
            return !cancel.is_cancelled();
        }
        tokio::select! { biased;
            _ = cancel.cancelled() => return false,
            _ = tokio::time::sleep(left.min(Duration::from_secs(15))) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retry_delay_includes_sleep_and_cannot_grow_on_clock_rollback() {
        let seconds = Duration::from_secs;
        assert_eq!(
            remaining(seconds(600), seconds(7200), seconds(2)),
            Duration::ZERO
        );
        assert_eq!(
            remaining(seconds(600), Duration::ZERO, seconds(450)),
            seconds(150)
        );
        assert_eq!(
            remaining(seconds(600), seconds(300), seconds(300)),
            seconds(300)
        );
    }
    #[test]
    fn first_request_and_mid_stream_disconnects_recover_only_on_clean_boundaries() {
        let mut history = turn("read_file");
        assert!(clean_boundary(&history[..1], 0, Some(0)));
        assert!(!clean_boundary(&history, 0, Some(0)));
        assert!(clean_boundary(&history, 3, Some(0)));
        history.push(history[0].clone());
        assert!(!clean_boundary(&history, 3, Some(0)));
        assert!(background_delay(
            "LLM调用失败: Stream error: stream closed before completion",
            0
        )
        .is_some());
        assert!(background_delay("工具执行失败: unexpected EOF", 0).is_none());
    }
    #[test]
    fn background_wait_is_bounded_and_excludes_policy_and_account_failures() {
        let err = "LLM调用失败: Provider request failed (HTTP 503, code None)";
        assert_eq!(background_delay(err, 0), Some(Duration::from_secs(5)));
        assert_eq!(background_delay(err, 5), Some(Duration::from_secs(600)));
        assert_eq!(background_delay(err, 6), None);
        for error in [
            "已取消",
            "LLM调用失败: HTTP 401",
            "工具执行失败: HTTP 503",
            "LLM调用失败: HTTP 403",
        ] {
            assert!(background_delay(error, 0).is_none());
        }
    }
    fn turn(name: &str) -> Vec<ChatMessage> {
        serde_json::from_value(serde_json::json!([
            {"role":"user","content":"下载一张图"},
            {"role":"assistant","tool_calls":[{"id":"a","type":"function","function":{"name":name,"arguments":"{}"}}]},
            {"role":"tool","name":name,"tool_call_id":"a","content":"source"}
        ])).unwrap()
    }
    #[test]
    fn recovery_is_scoped_to_the_last_unfinished_read_only_turn() {
        let t = turn("web_fetch");
        assert_eq!(
            resume_goal("继续", Some(ConversationRunStatus::Interrupted), &t),
            Some("下载一张图")
        );
        assert!(resume_goal("继续", Some(ConversationRunStatus::Cancelled), &t).is_none());
        assert!(resume_goal("其他问题", Some(ConversationRunStatus::Failed), &t).is_none());
        let e = "LLM调用失败: Timeout";
        assert!(delay(e, &t, 1).is_some());
        assert!(delay(e, &t, 2).is_none());
        assert!(delay("已达到本轮", &t, 0).is_none());
        for name in [
            "bash",
            "download_image",
            "write_file",
            "ask_user",
            "write_todos",
        ] {
            assert!(delay(e, &turn(name), 0).is_none());
        }
    }
    #[test]
    fn checkpoint_reloads_existing_receipts_once() {
        let db = crate::db::Database::new(std::path::Path::new(":memory:")).unwrap();
        let id = db.create_conversation("recovery").unwrap().id;
        let mut t = turn("web_fetch");
        let msg = crate::db::MessageRow::from_chat_message(&id, &t[0], 1).unwrap();
        db.accept_conversation_turn(&msg).unwrap();
        db.persist_steered_turn_messages(&id, &t, 0, &[]).unwrap();
        let cursor = t.len();
        let (loaded, start) = db.load_chat_history(&id).unwrap();
        assert_eq!(
            resume_goal(
                "继续",
                Some(ConversationRunStatus::Interrupted),
                &loaded[start.unwrap()..]
            ),
            Some("下载一张图")
        );
        t.push(
            serde_json::from_value(serde_json::json!({"role":"assistant","content":"finished"}))
                .unwrap(),
        );
        db.persist_steered_turn_messages(&id, &t, cursor, &[])
            .unwrap();
        assert_eq!(db.load_chat_messages(&id).unwrap().len(), 4);
    }

    #[tokio::test]
    async fn cancellation_interrupts_the_backoff() {
        let token = tokio_util::sync::CancellationToken::new();
        token.cancel();
        assert!(!wait(&token, Duration::from_secs(20)).await);
    }
}
