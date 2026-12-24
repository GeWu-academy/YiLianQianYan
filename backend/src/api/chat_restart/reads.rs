use super::*;
pub(in super::super) fn pending_read(db: &Database, job: &Restart) -> Option<serde_json::Value> {
    let raw: String = db
        .conn()
        .query_row(
            "SELECT options FROM chat_restart WHERE turn_id=?1 AND conversation_id=?2 AND armed=1",
            params![job.turn, job.conversation],
            |r| r.get(0),
        )
        .ok()?;
    let opts: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let pending = &opts["pending_read"];
    let path = pending["path"].as_str()?;
    let due = pending["due"].as_i64()?;
    let remaining = due
        .saturating_sub(chrono::Utc::now().timestamp_millis())
        .clamp(0, crate::tools::fs::MAX_READ_WAIT_MS as i64);
    Some(serde_json::json!({"path":path,"wait_ms":remaining,"_wait_until_ms":due}))
}

// A cancelled read is safe to resume from its last committed boundary.
// Persisting its synthetic terminal receipt would invalidate that boundary.
pub(in super::super) fn discardable_read_batch(tail: &[ChatMessage]) -> bool {
    let mut has_read = false;
    let mut interrupted = false;
    for m in tail {
        match m.role.as_str() {
            "system" => (),
            "assistant"
                if m.tool_calls.as_ref().is_some_and(|calls| {
                    !calls.is_empty()
                        && calls
                            .iter()
                            .all(|c| super::super::recovery::read_only_call(&c.function.name))
                }) =>
            {
                has_read = true
            }
            "tool"
                if m.name
                    .as_deref()
                    .is_some_and(super::super::recovery::read_only_call) =>
            {
                interrupted |= m
                    .content
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                    .is_some_and(|v| {
                        matches!(
                            v["reason"].as_str(),
                            Some(
                                "run_terminated_after_execution_started"
                                    | "run_terminated_before_execution_started"
                            )
                        )
                    });
            }
            _ => return false,
        }
    }
    has_read && interrupted
}
