use super::{options::ChatRequestOptions, AppServer, ChatRequest, Database};
use crate::integrations::llm::types::ChatMessage;
use rusqlite::params;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

tokio::task_local! {
    static RESTORING: Restart;
    pub(super) static JOURNAL: Journal;
}

#[derive(Clone)]
pub(super) struct Restart {
    pub(super) conversation: String,
    pub(super) turn: String,
    pub(super) user: String,
    pub(super) calls: usize,
    pub(super) attempt: usize,
    pub(super) slots: Arc<tokio::sync::Semaphore>,
}

pub(super) fn restoring() -> Option<Restart> {
    RESTORING.try_with(Clone::clone).ok()
}

pub(crate) fn init(db: &Database) -> Result<(), String> {
    db.conn()
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS chat_restart(
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES conversation_turns(id) ON DELETE CASCADE,
        options TEXT NOT NULL,workspace TEXT NOT NULL,
        armed INTEGER NOT NULL,completed_calls INTEGER NOT NULL
    )",
        )
        .map_err(|e| e.to_string())
}

const READY:&str="SELECT j.conversation_id,j.turn_id,t.user_message_id,j.completed_calls,j.options,m.content
 FROM chat_restart j JOIN conversations c ON c.id=j.conversation_id
 JOIN conversation_turns t ON t.id=j.turn_id AND t.conversation_id=c.id
 JOIN messages m ON m.id=t.user_message_id
 WHERE j.armed=1 AND c.run_status='interrupted' AND t.status IN ('running','interrupted')
 AND j.workspace=?1 AND t.id=(SELECT id FROM conversation_turns WHERE conversation_id=c.id ORDER BY started_at DESC,rowid DESC LIMIT 1)";

pub(super) fn check(
    db: &Database,
    root: &str,
    job: &Restart,
    history: &[ChatMessage],
    start: Option<usize>,
) -> Result<(), String> {
    let valid = db
        .conn()
        .query_row(
            &format!("{READY} AND j.turn_id=?2"),
            params![root, job.turn],
            |_| Ok(()),
        )
        .is_ok();
    let turn = start
        .and_then(|n| history.get(n..))
        .ok_or("续办目标不存在")?;
    if !valid
        || turn.iter().filter(|m| m.role == "user").count() != 1
        || turn.iter().filter(|m| m.role == "tool").count() != job.calls
        || turn
            .last()
            .is_none_or(|m| !matches!(m.role.as_str(), "tool" | "user"))
    {
        return Err("续办检查点已失效".into());
    }
    crate::agent::state::tool_protocol::validate(turn)
}

/// A scheduled startup retry has no live cancellation token yet and its turn
/// can have finished_at set. Settle that exact interrupted turn atomically.
pub(super) fn cancel_pending(
    db: &Database,
    conversation: &str,
    root: &str,
) -> Result<bool, String> {
    use rusqlite::OptionalExtension;
    let mut conn = db.conn();
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let turn: Option<String> = tx
        .query_row(
            &format!("{READY} AND j.conversation_id=?2"),
            params![root, conversation],
            |row| row.get(1),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(turn) = turn else { return Ok(false) };
    let now = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "UPDATE conversation_turns SET status='cancelled',finished_at=?2 WHERE id=?1",
        params![turn, now],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("UPDATE conversations SET run_status='cancelled',run_error=NULL,run_finished_at=?2,updated_at=?2 WHERE id=?1",params![conversation,now]).map_err(|e|e.to_string())?;
    tx.execute("DELETE FROM chat_restart WHERE turn_id=?1", [turn])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(true)
}

pub(super) fn activate(db: &Database, job: &Restart) -> Result<(), String> {
    let mut conn = db.conn();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    if tx.execute("UPDATE conversation_turns SET status='running',finished_at=NULL WHERE id=?1 AND status IN ('running','interrupted')", [&job.turn]).map_err(|e|e.to_string())?!=1 ||
       tx.execute("UPDATE conversations SET run_status='running',run_error=NULL,run_finished_at=NULL WHERE id=?1 AND run_status='interrupted'",[&job.conversation]).map_err(|e|e.to_string())?!=1{
        return Err("目标已变更或停止".into())
    }
    tx.commit().map_err(|e| e.to_string())
}

pub(super) fn resumable_boundary(db: &Database, turn: &str, restarting: bool) -> bool {
    db.conn()
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_restart j
        JOIN conversations c ON c.id=j.conversation_id
        WHERE j.turn_id=?1 AND j.armed=1 AND c.run_status='running'
        AND (j.completed_calls>0 OR ?2))",
            params![turn, restarting],
            |row| row.get(0),
        )
        .unwrap_or(false)
}

pub(crate) async fn resume_interrupted(server: Arc<AppServer>) -> usize {
    let slots = Arc::new(tokio::sync::Semaphore::new(4));
    let pending = (|| -> rusqlite::Result<Vec<_>> {
        let conn = server.db.conn();
        let mut stmt = conn.prepare(READY)?;
        let rows = stmt.query_map([&server.workspace_root], |r| {
            Ok((
                Restart {
                    conversation: r.get(0)?,
                    turn: r.get(1)?,
                    user: r.get(2)?,
                    calls: r.get(3)?,
                    attempt: 0,
                    slots: slots.clone(),
                },
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        rows.collect()
    })();
    let jobs = match pending {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(%e,"restart queue unavailable");
            return 0;
        }
    };
    // Each delay runs independently. Only a ready job occupies a running slot.
    futures::future::join_all(jobs.into_iter().map(|(job, options, message)| {
        resume_one(server.clone(), slots.clone(), job, options, message)
    }))
    .await
    .into_iter()
    .filter(|ok| *ok)
    .count()
}

pub(super) fn schedule(
    db: &Database,
    turn: &str,
    attempt: usize,
    delay: std::time::Duration,
) -> Result<(), String> {
    let due = chrono::Utc::now()
        .timestamp_millis()
        .saturating_add(delay.as_millis() as i64);
    let changed=db.conn().execute(
        "UPDATE chat_restart SET options=json_set(options,'$.retry_attempt',?1,'$.retry_at',?2) WHERE turn_id=?3 AND armed=1",
        params![attempt,due,turn]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return Err("续办计划已取消或检查点已失效".into());
    }
    Ok(())
}

fn bound(db: &Database, job: &Restart, root: &str, expected: &[String]) -> bool {
    let conn = db.conn();
    let valid = conn
        .query_row(
            &format!("{READY} AND j.turn_id=?2"),
            params![root, job.turn],
            |_| Ok(()),
        )
        .is_ok();
    if !valid {
        return false;
    }
    let Ok(mut stmt)=conn.prepare("SELECT a.resource_id FROM message_attachments a WHERE a.message_id=?1 AND EXISTS(SELECT 1 FROM resource_bindings b WHERE b.resource_id=a.resource_id AND b.target_kind='conversation' AND b.target_id=?2 AND b.owner='local-user') ORDER BY a.position") else{return false};
    let Ok(rows) = stmt.query_map(params![job.user, job.conversation], |r| {
        r.get::<_, String>(0)
    }) else {
        return false;
    };
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .is_ok_and(|ids| ids == expected)
}

async fn resume_one(
    server: Arc<AppServer>,
    slots: Arc<tokio::sync::Semaphore>,
    mut job: Restart,
    raw: String,
    message: String,
) -> bool {
    use axum::response::IntoResponse;
    use futures::StreamExt;
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let Ok(options) = serde_json::from_str::<ChatRequestOptions>(&raw) else {
        return false;
    };
    let resources = match meta.get("resource_ids") {
        Some(v) => match serde_json::from_value::<Vec<String>>(v.clone()) {
            Ok(ids) => ids,
            Err(_) => return false,
        },
        None => vec![],
    };
    job.attempt = meta["retry_attempt"].as_u64().unwrap_or_default() as usize;
    let due = meta["retry_at"].as_i64().unwrap_or_default();
    let mut wait = std::time::Duration::from_millis(
        due.saturating_sub(chrono::Utc::now().timestamp_millis())
            .max(0) as u64,
    );
    let mut restore = meta["software_flow"].get("windows").cloned();
    loop {
        if !wait.is_zero()
            && !super::recovery::wait(&server.cloud_revocation_retry_cancel, wait).await
        {
            return false;
        }
        let permit = tokio::select! {
            biased;
            _ = server.cloud_revocation_retry_cancel.cancelled()=>return false,
            acquired=slots.acquire()=>match acquired {Ok(p)=>p,Err(_)=>return false},
        };
        if server.cloud_revocation_retry_cancel.is_cancelled()
            || !bound(&server.db, &job, &server.workspace_root, &resources)
        {
            return false;
        }
        if let Some(snapshot) = restore.take() {
            let runtime = server.software_runtime.clone();
            for _ in 0..200 {
                if runtime.available() {
                    break;
                }
                tokio::select! {
                    _=server.cloud_revocation_retry_cancel.cancelled()=>return false,
                    _=tokio::time::sleep(std::time::Duration::from_millis(50))=>{}
                }
            }
            if !runtime.available() || !bound(&server.db, &job, &server.workspace_root, &resources)
            {
                return false;
            }
            let conversation = job.conversation.clone();
            if !matches!(
                tokio::task::spawn_blocking(
                    move || runtime.restore_windows(&conversation, &snapshot)
                )
                .await,
                Ok(Ok(()))
            ) {
                server.log_buffer.push(
                    "warn",
                    "agent",
                    "原授权窗口或权限已变化，未自动重放软件操作",
                );
                return false;
            }
        }
        let req = ChatRequest {
            conversation_id: Some(job.conversation.clone()),
            message: message.clone(),
            options: options.clone(),
            resource_ids: resources.clone(),
            goal_ref: None,
            workflow_id: None,
        };
        match RESTORING
            .scope(
                job.clone(),
                super::chat_handler(axum::extract::State(server.clone()), axum::Json(req)),
            )
            .await
        {
            Ok(response) => {
                // Preparation is done. The spawned run holds a slot only while executing.
                drop(permit);
                server.log_buffer.push(
                    "info",
                    "agent",
                    &format!(
                        "自动续办已启动，恢复 {} 条工具回执，保留 {} 次重试记录",
                        job.calls, job.attempt
                    ),
                );
                let mut body = response.into_response().into_body().into_data_stream();
                while body.next().await.is_some() {}
                return true;
            }
            Err((status, _)) if matches!(status.as_u16(), 408 | 429 | 502 | 503 | 504) => {
                drop(permit);
                let Some(seconds) = super::recovery::RETRY_SECONDS.get(job.attempt) else {
                    return false;
                };
                wait = std::time::Duration::from_secs(*seconds);
                job.attempt += 1;
                if let Err(e) = schedule(&server.db, &job.turn, job.attempt, wait) {
                    tracing::warn!(%e,"cannot persist restart retry");
                    return false;
                }
                server.log_buffer.push(
                    "warn",
                    "agent",
                    &format!("续办服务暂时不可用，{seconds} 秒后重新检查"),
                );
            }
            Err((status, _)) => {
                tracing::warn!(%status,"interrupted turn was not restarted");
                return false;
            }
        }
    }
}

pub(super) struct Journal {
    pub(super) software: Option<Arc<crate::software::SoftwareRuntime>>,
    db: Database,
    conversation: String,
    turn: String,
    start: usize,
    cursor: Arc<AtomicUsize>,
    completed: Vec<(String, serde_json::Value)>,
}

impl Journal {
    pub(super) fn open(
        db: &Database,
        conversation: &str,
        turn: &str,
        root: &str,
        options: &ChatRequestOptions,
        resources: &[String],
        start: usize,
        cursor: Arc<AtomicUsize>,
        history: &[ChatMessage],
    ) -> Result<Self, String> {
        let completed = history[start..]
            .iter()
            .flat_map(|m| m.tool_calls.iter().flatten())
            .filter_map(|c| {
                Some((
                    c.function.name.clone(),
                    serde_json::from_str(&c.function.arguments).ok()?,
                ))
            })
            .collect::<Vec<_>>();
        let mut options = serde_json::to_value(options).map_err(|e| e.to_string())?;
        options["resource_ids"] = serde_json::json!(resources);
        let options = options.to_string();
        db.conn()
            .execute(
                "INSERT INTO chat_restart VALUES(?1,?2,?3,?4,1,?5)
                ON CONFLICT(conversation_id) DO UPDATE SET
                options=CASE WHEN chat_restart.turn_id=excluded.turn_id THEN chat_restart.options ELSE excluded.options END,
                turn_id=excluded.turn_id,workspace=excluded.workspace,armed=1,completed_calls=excluded.completed_calls",
                params![conversation, turn, options, root, completed.len()],
            )
            .map_err(|e| e.to_string())?;
        Ok(Self {
            software: None,
            db: db.clone(),
            conversation: conversation.into(),
            turn: turn.into(),
            start,
            cursor,
            completed,
        })
    }
    fn disarm(&self) -> Result<(), String> {
        let changed = self
            .db
            .conn()
            .execute(
                "UPDATE chat_restart SET armed=0 WHERE turn_id=?1",
                [&self.turn],
            )
            .map_err(|e| e.to_string())?;
        if changed != 1 {
            return Err("本轮续办检查点已失效".into());
        }
        Ok(())
    }
}

#[path = "chat_restart/reads.rs"]
mod reads;
pub(super) use reads::{discardable_read_batch, pending_read};

pub(crate) fn checkpoint_dispatch(
    id: &str,
    tool: &str,
    args: &serde_json::Value,
) -> Result<(), String> {
    JOURNAL
        .try_with(|j| {
            if j.conversation != id {
                return Ok(());
            }
            if tool=="read_file" {
                if let (Some(ms),Some(path))=(args["wait_ms"].as_u64().filter(|ms|*ms>0),args["path"].as_str()){
                    // Preserve the first absolute deadline across preparation and restarts.
                    let cap=chrono::Utc::now().timestamp_millis()+ms.min(crate::tools::fs::MAX_READ_WAIT_MS) as i64;
                    let due=args["_wait_until_ms"].as_i64().map_or(cap,|original|original.min(cap));
                    j.db.conn().execute(
                        "UPDATE chat_restart SET options=json_set(options,'$.pending_read',json_object('path',?2,'due',?3)) WHERE turn_id=?1 AND armed=1",
                        params![j.turn,path,due]).map_err(|e|e.to_string())?;
                }
            }
            // These two operations only observe the current authorized session.
            // If interrupted in flight the previous committed batch is still valid.
            if !super::recovery::read_only_call(tool) {
                if j.completed.iter().any(|(n, a)| n == tool && a == args) {
                    return Err("已阻止重启后重复执行相同写入，请先核对已有操作回执".into());
                }
                j.disarm()?;
            }
            Ok(())
        })
        .unwrap_or(Ok(()))
}

pub(super) fn saved_flow(db: &Database, turn: &str) -> Option<serde_json::Value> {
    let raw=db.conn().query_row("SELECT json_extract(options,'$.software_flow') FROM chat_restart WHERE turn_id=?1 AND armed=1",[turn],|r| r.get::<_,Option<String>>(0)).ok()??;
    serde_json::from_str(&raw).ok()
}

pub(crate) fn current_flow(id: &str) -> Option<serde_json::Value> {
    JOURNAL
        .try_with(|j| {
            if j.conversation == id {
                saved_flow(&j.db, &j.turn)
            } else {
                None
            }
        })
        .ok()
        .flatten()
}

#[cfg(test)]
fn checkpoint_turn(id: &str, messages: &[ChatMessage]) -> Result<(), String> {
    checkpoint_progress(id, messages, None)
}
pub(crate) fn checkpoint_progress(
    id: &str,
    messages: &[ChatMessage],
    progress: Option<(Vec<String>, serde_json::Value)>,
) -> Result<(), String> {
    JOURNAL
        .try_with(|j| {
            if j.conversation != id {
                return Ok(());
            }
            let turn = &messages[j.start..];
            if turn.iter().filter(|m| m.role == "user").count() != 1 {
                return j.disarm();
            }
            let cursor = j.cursor.load(Ordering::Relaxed);
            if messages.len() <= cursor || !messages[cursor..].iter().any(|m| m.role == "tool") {
                return Ok(());
            }
            crate::agent::state::tool_protocol::validate(turn)?;
            let calls = turn.iter().filter(|m| m.role == "tool").count();
            let denied = turn
                .iter()
                .filter(|m| m.role == "tool")
                .filter_map(|m| m.content.as_deref())
                .any(|text| {
                    [
                        "已保存的权限规则禁止",
                        "当前权限策略禁止",
                        "安全检查未完成",
                        "Approval cancelled",
                    ]
                    .iter()
                    .any(|prefix| text.starts_with(prefix))
                });
            let mut armed = !denied;
            let flow = progress.and_then(|(ids, mut state)| {
                let windows = j.software.as_ref()?.checkpoint_windows(id, &ids).ok()?;
                state["windows"] = windows;
                Some(state.to_string())
            });
            if flow.is_none()
                && turn
                    .iter()
                    .any(|m| m.role == "tool" && m.name.as_deref() == Some("software_control"))
            {
                armed = false;
            }
            j.db.persist_turn_batch(
                id,
                messages,
                cursor,
                &[],
                Some((&j.turn, armed, calls, flow.as_deref())),
            )?;
            j.cursor.store(messages.len(), Ordering::Relaxed);
            Ok(())
        })
        .unwrap_or(Ok(()))
}

pub(super) fn close(db: &Database, turn: &str) {
    if let Err(e) = db
        .conn()
        .execute("DELETE FROM chat_restart WHERE turn_id=?1", [turn])
    {
        tracing::warn!(%e,"chat checkpoint cleanup failed");
    }
}
#[cfg(test)]
#[path = "chat_restart/tests.rs"]
mod tests;
