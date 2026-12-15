//! Proactive posts are local assistant messages, never submitted user turns.
use super::Goal;
use crate::{
    app::state::AppServer,
    db::{insert_chat_message_on, Database, MessageRow},
    safety::{contains_sensitive_content, sha256_hex},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use std::sync::Arc;

#[cfg(test)]
mod tests;

fn thread_id(workspace: Option<&str>) -> String {
    let scope = workspace.map_or_else(|| "personal".to_string(), |id| format!("workspace:{id}"));
    format!("proactive-{}", sha256_hex(scope.as_bytes()))
}

fn excerpt(text: &str, limit: usize) -> String {
    if contains_sensitive_content(text) {
        return "这段内容含敏感信息，请在原位置核对。".into();
    }
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut snippet = line.chars().take(limit).collect::<String>();
    if line.chars().count() > limit {
        snippet.push('…');
    }
    // Source excerpts are shown as text, even when the original includes Markdown.
    snippet.replace(['[', ']', '<', '>', '`', '*', '_', '|'], " ")
}

fn compose(goal: &Goal, tone: &str) -> String {
    let finding = &goal.finding;
    let title = excerpt(&finding.title, 80);
    let evidence = excerpt(&finding.evidence, 200);
    let action = excerpt(&finding.action, 220);
    let next = excerpt(&finding.next, 160);
    let lead = match tone {
        "brief" => title,
        "companion" => format!("我留意到一件和你有关的事，想和你聊聊「{title}」。"),
        _ => format!("我在跟进「{title}」。"),
    };
    let mut message = format!("**{lead}**\n\n{action}");
    if !evidence.is_empty() {
        message.push_str(&format!("\n\n依据　{evidence}"));
    }
    if let Some(review) = goal
        .review
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        message.push_str(&format!("\n\n复盘　{}", excerpt(review, 240)));
    }
    if !next.is_empty() {
        message.push_str(&format!("\n\n下一步　{next}"));
    }
    message
}

pub(super) fn deliver(
    server: &AppServer,
    goal: &Goal,
    tone: &str,
    now: i64,
) -> Result<String, String> {
    let finding = &goal.finding;
    let scope = finding.workspace_id.as_deref();
    let conversation = thread_id(scope);
    // Share the same per-conversation gate as normal turns and approval resumes.
    // Skip this opportunity rather than waiting inside a synchronous scheduler.
    let gate = server
        .chat_turn_gates
        .lock()
        .entry(conversation.clone())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone();
    let _guard = gate
        .try_lock_owned()
        .map_err(|_| "小涟正在回复这段对话，稍后再提醒")?;
    if server.active_tasks.lock().contains_key(&conversation) {
        return Err("当前对话仍在运行".into());
    }
    let key = serde_json::to_vec(&(&conversation, &goal.id, &finding.fingerprint, &goal.review))
        .map_err(|e| e.to_string())?;
    let id = format!("proactive-message-{}", sha256_hex(&key));
    append(
        &server.db,
        scope,
        &conversation,
        &id,
        &compose(goal, tone),
        now,
    )?;
    Ok(conversation)
}

fn append(
    db: &Database,
    scope: Option<&str>,
    conversation: &str,
    id: &str,
    text: &str,
    now: i64,
) -> Result<(), String> {
    let mut conn = db.conn();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let title = if let Some(space) = scope {
        let name: String = tx
            .query_row(
                "SELECT name FROM workspaces WHERE id=?1 AND status='active'",
                [space],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?
            .ok_or("该空间已不可用")?;
        format!("小涟主动跟进 · {}", excerpt(&name, 32))
    } else {
        "小涟主动跟进 · 个人".into()
    };
    let existing: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT c.run_status,w.value FROM conversations c LEFT JOIN settings w
         ON w.key='conversation_workspace:'||c.id WHERE c.id=?1",
            [conversation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((status, workspace)) = existing {
        if workspace.as_deref() != scope {
            return Err("对话所属空间已改变，已保留原对话".into());
        }
        if !matches!(
            status.as_str(),
            "idle" | "completed" | "cancelled" | "failed" | "interrupted"
        ) {
            return Err("请等待当前对话处理完毕".into());
        }
        let already: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND conversation_id=?2)",
                params![id, conversation],
                |r| r.get(0),
            )
            .map_err(err)?;
        if already {
            return Ok(());
        }
    } else {
        tx.execute(
            "INSERT INTO conversations(id,title,created_at,updated_at) VALUES(?1,?2,?3,?3)",
            params![conversation, title, now],
        )
        .map_err(err)?;
        if let Some(space) = scope {
            tx.execute(
                "INSERT INTO settings(key,value) VALUES('conversation_workspace:'||?1,?2)",
                params![conversation, space],
            )
            .map_err(err)?;
        }
    }
    let message = MessageRow {
        id: id.into(),
        conversation_id: conversation.into(),
        role: "assistant".into(),
        content: text.into(),
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
        created_at: now,
    };
    insert_chat_message_on(&tx, &message, None)?;
    tx.execute(
        "UPDATE conversations SET updated_at=max(updated_at,?2) WHERE id=?1",
        params![conversation, now],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}
