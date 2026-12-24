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

pub(super) fn pending_read(db: &Database, job: &Restart) -> Option<serde_json::Value> {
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
pub(super) fn discardable_read_batch(tail: &[ChatMessage]) -> bool {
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
                            .all(|c| super::recovery::read_only_call(&c.function.name))
                }) =>
            {
                has_read = true
            }
            "tool"
                if m.name
                    .as_deref()
                    .is_some_and(super::recovery::read_only_call) =>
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
mod tests {
    use super::*;
    use crate::db::{ConversationRunStatus, MessageRow};
    use serde_json::json;

    #[tokio::test]
    async fn interrupted_reads_only_roll_back_the_uncommitted_tail() {
        for (tool, want) in [
            ("read_file", true),
            ("software_observe", true),
            ("write_file", false),
            ("software_control", false),
        ] {
            let tail:Vec<ChatMessage>=serde_json::from_value(json!([
                {"role":"assistant","tool_calls":[{"id":"id","type":"function","function":{"name":tool,"arguments":"{}"}}]},
                {"role":"tool","tool_call_id":"id","name":tool,"content":"{\"reason\":\"run_terminated_after_execution_started\"}"}
            ])).unwrap();
            assert_eq!(discardable_read_batch(&tail), want);
        }
    }
    #[tokio::test]
    async fn incomplete_batch_rolls_back_receipts_and_keeps_last_read_checkpoint() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        init(&db).unwrap();
        let id = db.create_conversation("reading").unwrap().id;
        let msgs: Vec<ChatMessage> = serde_json::from_value(json!([
            {"role":"user","content":"观察并核对"},
            {"role":"assistant","tool_calls":[{"id":"r","type":"function","function":{"name":"software_observe","arguments":"{}"}}]},
            {"role":"tool","tool_call_id":"r","name":"software_observe","content":"已核对"}
        ])).unwrap();
        let user = MessageRow::from_chat_message(&id, &msgs[0], 1).unwrap();
        let turn = db.accept_conversation_turn(&user).unwrap();
        let cursor = Arc::new(AtomicUsize::new(1));
        let journal = Journal::open(
            &db,
            &id,
            &turn,
            "workspace",
            &ChatRequestOptions::default(),
            &[],
            0,
            cursor.clone(),
            &msgs[..1],
        )
        .unwrap();
        JOURNAL.scope(journal,async {
            let job=Restart{conversation:id.clone(),turn:turn.clone(),user:user.id.clone(),calls:0,attempt:0,slots:Arc::new(tokio::sync::Semaphore::new(1))};
            checkpoint_dispatch(&id,"read_file",&json!({"path":"incoming.txt","wait_ms":15000})).unwrap();
            let p=pending_read(&db,&job).unwrap();
            assert_eq!(p["path"],"incoming.txt");
            assert!((1..=15000).contains(&p["wait_ms"].as_u64().unwrap()));
            checkpoint_dispatch(&id,"read_file",&p).unwrap();
            assert_eq!(pending_read(&db,&job).unwrap()["_wait_until_ms"],p["_wait_until_ms"]);
            checkpoint_dispatch(&id,"read_file",&json!({"path":"next.txt","wait_ms":43_200_000})).unwrap();
            let long=pending_read(&db,&job).unwrap();
            assert!(long["wait_ms"].as_u64().unwrap()>11*3_600_000);
            checkpoint_dispatch(&id,"read_file",&long).unwrap();
            assert_eq!(pending_read(&db,&job).unwrap()["_wait_until_ms"],long["_wait_until_ms"]);
            for tool in ["software_sessions", "software_observe"] {
                checkpoint_dispatch(&id,tool,&json!({})).unwrap();
                assert!(resumable_boundary(&db,&turn,true));
            }
            db.conn().execute_batch("CREATE TRIGGER reject_cursor BEFORE UPDATE OF completed_calls ON chat_restart BEGIN SELECT RAISE(ABORT,'simulated interruption'); END;").unwrap();
            assert!(checkpoint_turn(&id,&msgs).is_err());
            assert!(pending_read(&db,&job).is_some());
            assert_eq!(db.load_chat_messages(&id).unwrap().len(),1);
            assert_eq!(cursor.load(Ordering::Relaxed),1);
            assert!(!resumable_boundary(&db,&turn,false));
            db.conn().execute_batch("DROP TRIGGER reject_cursor").unwrap();
            checkpoint_turn(&id,&msgs).unwrap();
            assert!(pending_read(&db,&job).is_none());
            assert_eq!(db.load_chat_messages(&id).unwrap().len(),3);
            assert!(resumable_boundary(&db,&turn,false));
            checkpoint_dispatch(&id,"software_control",&json!({})).unwrap();
            assert!(!resumable_boundary(&db,&turn,true));
        }).await;
    }

    #[tokio::test]
    async fn interrupted_wait_survives_two_restarts_and_stop_removes_job() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        init(&db).unwrap();
        let id = db.create_conversation("queue").unwrap().id;
        let history: Vec<ChatMessage> =
            serde_json::from_value(json!([{"role":"user","content":"运行测试"}])).unwrap();
        let user = MessageRow::from_chat_message(&id, &history[0], 1).unwrap();
        let turn = db.accept_conversation_turn(&user).unwrap();
        let job = Restart {
            conversation: id.clone(),
            turn: turn.clone(),
            user: user.id,
            calls: 0,
            attempt: 0,
            slots: Arc::new(tokio::sync::Semaphore::new(1)),
        };
        let reopen = || {
            Journal::open(
                &db,
                &id,
                &turn,
                "workspace",
                &ChatRequestOptions::default(),
                &[],
                0,
                Arc::new(AtomicUsize::new(1)),
                &history,
            )
            .unwrap()
        };
        let options = || {
            db.conn()
                .query_row(
                    "SELECT options FROM chat_restart WHERE turn_id=?1",
                    [&turn],
                    |row| row.get::<_, String>(0),
                )
                .unwrap()
        };
        reopen();
        schedule(&db, &turn, 3, std::time::Duration::from_secs(60)).unwrap();
        let saved = options();
        for _ in 0..2 {
            db.interrupt_running_conversations().unwrap();
            check(&db, "workspace", &job, &history, Some(0)).unwrap();
            activate(&db, &job).unwrap();
            reopen();
            assert_eq!(options(), saved);
            assert!(!cancel_pending(&db, &id, "workspace").unwrap());
        }
        db.set_conversation_run_status(&id, ConversationRunStatus::Interrupted, None)
            .unwrap();
        assert!(!cancel_pending(&db, &id, "different").unwrap());
        assert!(cancel_pending(&db, &id, "workspace").unwrap());
        assert!(!cancel_pending(&db, &id, "workspace").unwrap());
        assert!(activate(&db, &job).is_err());
        assert!(schedule(&db, &turn, 4, std::time::Duration::from_secs(120)).is_err());
        assert_eq!(
            db.conversation_run_status(&id).unwrap(),
            Some(ConversationRunStatus::Cancelled)
        );
        assert_eq!(db.conversation_turns(&id).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn restart_reuses_same_turn_and_never_repeats_prior_write() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        init(&db).unwrap();
        let id = db.create_conversation("recover").unwrap().id;
        let msgs:Vec<ChatMessage>=serde_json::from_value(json!([
            {"role":"user","content":"创建文件后读取内容"},
            {"role":"assistant","tool_calls":[{"id":"a","type":"function","function":{"name":"write_file","arguments":"{\"path\":\"a\"}"}}]},
            {"role":"tool","tool_call_id":"a","name":"write_file","content":"已写入"}
        ])).unwrap();
        let user = MessageRow::from_chat_message(&id, &msgs[0], 1).unwrap();
        let turn = db.accept_conversation_turn(&user).unwrap();
        let job = Restart {
            conversation: id.clone(),
            turn: turn.clone(),
            user: user.id,
            calls: 1,
            attempt: 0,
            slots: Arc::new(tokio::sync::Semaphore::new(1)),
        };
        let opts = ChatRequestOptions::default();
        let cursor = Arc::new(AtomicUsize::new(0));
        let make = |history: &[ChatMessage]| {
            Journal::open(
                &db,
                &id,
                &turn,
                "root",
                &opts,
                &[],
                0,
                cursor.clone(),
                history,
            )
            .unwrap()
        };
        JOURNAL
            .scope(make(&msgs[..1]), async {
                checkpoint_dispatch(&id, "write_file", &json!({"path":"a"})).unwrap();
                assert!(checkpoint_turn(&id, &msgs[..2]).is_ok());
                let armed: bool = db
                    .conn()
                    .query_row("SELECT armed FROM chat_restart", [], |r| r.get(0))
                    .unwrap();
                assert!(!armed);
                checkpoint_turn(&id, &msgs).unwrap();
                checkpoint_turn(&id, &msgs).unwrap();
            })
            .await;
        assert!(resumable_boundary(&db, &turn, false));
        schedule(&db, &turn, 2, std::time::Duration::from_secs(20)).unwrap();
        db.interrupt_running_conversations().unwrap();
        assert!(!resumable_boundary(&db, &turn, true));
        let (history, start) = db.load_chat_history(&id).unwrap();
        assert_eq!(history.len(), 3);
        assert!(check(&db, "other", &job, &history, start).is_err());
        check(&db, "root", &job, &history, start).unwrap();
        assert!(bound(&db, &job, "root", &[]));
        assert!(!bound(&db, &job, "root", &["unbound".into()]));
        activate(&db, &job).unwrap();
        assert!(activate(&db, &job).is_err());
        JOURNAL
            .scope(make(&history), async {
                let meta: String = db
                    .conn()
                    .query_row("SELECT options FROM chat_restart", [], |row| row.get(0))
                    .unwrap();
                let saved: serde_json::Value = serde_json::from_str(&meta).unwrap();
                assert_eq!(saved["retry_attempt"], 2);
                assert!(
                    saved["retry_at"].as_i64().unwrap() > chrono::Utc::now().timestamp_millis()
                );
                assert!(checkpoint_dispatch(&id, "write_file", &json!({"path":"a"})).is_err());
                assert!(checkpoint_dispatch(&id, "read_file", &json!({"path":"a"})).is_ok());
            })
            .await;
        db.set_conversation_run_status(&id, ConversationRunStatus::Cancelled, None)
            .unwrap();
        assert!(check(&db, "root", &job, &history, start).is_err());
        assert_eq!(db.conversation_turns(&id).unwrap().len(), 1);
    }
}
