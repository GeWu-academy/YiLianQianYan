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

pub(super) fn thread_id(workspace: Option<&str>) -> String {
    let scope = workspace.map_or_else(|| "personal".to_string(), |id| format!("workspace:{id}"));
    format!("proactive-{}", sha256_hex(scope.as_bytes()))
}

pub(super) fn excerpt(text: &str, limit: usize) -> String {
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
    let opening = super::initiative::opening(goal, tone);
    let title = opening.subject;
    let lead = match tone {
        "brief" => title,
        "companion" => format!("刚才又想起你提过的「{title}」。"),
        _ => format!("关于「{title}」"),
    };
    let mut parts = vec![format!("**{lead}**")];
    if !opening.thought.is_empty() {
        parts.push(opening.thought);
    }
    if tone != "brief" && goal.finding.kind != "manual" {
        let evidence = excerpt(&goal.finding.evidence, 200);
        if !evidence.is_empty() {
            parts.push(evidence);
        }
    }
    parts.push(opening.question);
    parts.join("\n\n")
}

pub(super) fn post_id(thread: &str, goal: &Goal) -> Option<String> {
    let key =
        serde_json::to_vec(&(thread, &goal.id, &goal.finding.fingerprint, &goal.review)).ok()?;
    Some(format!("proactive-message-{}", sha256_hex(&key)))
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
    let key = serde_json::to_vec(&(&conversation, &goal.id, &finding.fingerprint, &goal.review))
        .map_err(|e| e.to_string())?;
    post(server, scope, &key, &compose(goal, tone), now, Some(goal))
}

pub(super) fn greet(
    server: &AppServer,
    date: &str,
    opening: &super::initiative::Invitation,
    now: i64,
) -> Result<String, String> {
    let key = format!("daily-conversation:{date}");
    let text = format!("**{}**\n\n{}", opening.subject, opening.question);
    post(server, None, key.as_bytes(), &text, now, None)
}

fn post(
    server: &AppServer,
    scope: Option<&str>,
    key: &[u8],
    text: &str,
    now: i64,
    goal: Option<&Goal>,
) -> Result<String, String> {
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
    let id = format!("proactive-message-{}", sha256_hex(key));
    append_with_source(&server.db, scope, &conversation, &id, text, now, goal)?;
    Ok(conversation)
}

#[cfg(test)]
fn append(
    db: &Database,
    scope: Option<&str>,
    conversation: &str,
    id: &str,
    text: &str,
    now: i64,
) -> Result<(), String> {
    append_with_source(db, scope, conversation, id, text, now, None)
}
fn append_with_source(
    db: &Database,
    scope: Option<&str>,
    conversation: &str,
    id: &str,
    text: &str,
    now: i64,
    goal: Option<&Goal>,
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
    let mut body = text.to_owned();
    let mut binding = None;
    if let Some(g) = goal.filter(|g| {
        matches!(
            g.finding.kind.as_str(),
            "conversation" | "research" | "manual"
        ) && g
            .finding
            .route
            .as_deref()
            .is_some_and(|s| s.starts_with("/chat/"))
    }) {
        let ctx = super::continuity::for_post(&tx, g)
            .map_err(err)?
            .ok_or("无法核实原消息，请回到原对话重新选择。")?;
        if g.finding.kind != "manual" {
            if ctx.closed {
                return Err("原对话已经结束这项跟进。".into());
            }
            if ctx.scheduled || ctx.plan.is_some() {
                return Err("该事项已有待办，不再重复提醒。".into());
            }
            if !g.finding.evidence.starts_with(&ctx.narrative()) {
                return Err("原对话已经变化，请刷新跟进。".into());
            }
            if ctx.request.is_some() {
                let opening = super::initiative::opening(g, "balanced");
                body = format!(
                    "**关于「{}」**\n\n{}\n\n{}",
                    opening.subject,
                    ctx.narrative(),
                    opening.question
                );
            } else if !body.contains(&excerpt(&ctx.original, 64)) {
                body = format!("{}\n\n{}", ctx.narrative(), body);
            }
        }
        if let Some((before, last)) = body.rsplit_once("\n\n") {
            body = format!("{before}\n\n[查看原话]({})\n\n{last}", ctx.origin.url());
        } else {
            body.push_str(&format!("\n\n[查看原话]({})", ctx.origin.url()));
        }
        binding = Some((ctx.origin, g));
    }
    let message = MessageRow {
        id: id.into(),
        conversation_id: conversation.into(),
        role: "assistant".into(),
        content: body,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
        tool_result: None,
        created_at: now,
    };
    insert_chat_message_on(&tx, &message, None)?;
    if let Some((origin, g)) = binding {
        tx.execute("INSERT INTO proactive_message_sources(post_id,goal_id,source_chat,cue_id,subject_id,kind) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id,g.id,origin.chat,origin.cue,origin.subject,g.finding.kind]).map_err(err)?;
    }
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
