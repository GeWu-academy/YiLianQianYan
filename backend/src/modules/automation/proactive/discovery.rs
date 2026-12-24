//! Bounded, read-only local discovery. No model, filesystem walk or tool execution.
use super::Finding;
use crate::{
    app::state::AppServer,
    db::Database,
    safety::{contains_sensitive_content, sha256_hex},
};
use rusqlite::Connection;
use std::collections::{BTreeMap, BTreeSet};
mod conversations;
mod records;
#[cfg(test)]
mod tests;
const DAY: i64 = 86_400_000;

pub(super) fn discover(
    server: &AppServer,
    now: i64,
    sources: &[String],
) -> Result<Vec<Finding>, String> {
    scan(&server.db, now, sources).map_err(|e| format!("读取主动关注来源失败：{e}"))
}

fn scan(db: &Database, now: i64, sources: &[String]) -> rusqlite::Result<Vec<Finding>> {
    let enabled = |name: &str| sources.iter().any(|s| s == name);
    let prefs = enabled("interest") && crate::modules::onboarding::allowed(db, "memory");
    let files = enabled("files") && crate::modules::onboarding::allowed(db, "files");
    let conn = db.conn();
    let mut findings = Vec::new();
    if enabled("conversation") || enabled("research") {
        conversations::scan(
            &conn,
            now,
            enabled("conversation"),
            enabled("research"),
            &mut findings,
        )?;
    }
    if enabled("project") || enabled("review") {
        records::projects(
            &conn,
            now,
            enabled("project"),
            enabled("review"),
            &mut findings,
        )?;
    }
    if enabled("review") || enabled("habit") {
        records::executions(
            &conn,
            now,
            enabled("review"),
            enabled("habit"),
            &mut findings,
        )?;
    }
    if prefs {
        records::interests(&conn, now, &mut findings)?;
    }
    if files {
        records::files(&conn, now, &mut findings)?;
    }
    drop(conn);
    findings.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.key.cmp(&b.key)));
    let mut counts = BTreeMap::new();
    findings.retain(|f| {
        let count = counts
            .entry((f.kind.clone(), f.workspace_id.clone()))
            .or_insert(0);
        *count += 1;
        *count <= 3
    });
    findings.truncate(20);
    Ok(findings)
}

// Restrict discoveries to desktop originals. Channel messages and delegated
// prompts are not requests by this user, even when stored with role=user.
pub(super) const LOCAL:&str="WITH local_chats AS (
    SELECT c.id,s.value AS workspace FROM conversations c
    LEFT JOIN settings s ON s.key='conversation_workspace:'||c.id
    WHERE c.id NOT LIKE 'proactive-%' AND c.title NOT LIKE '小涟主动跟进%'
    AND c.run_status NOT IN ('running','waiting_approval','waiting_input')
    AND (s.value IS NULL OR EXISTS(SELECT 1 FROM workspaces w WHERE w.id=s.value AND w.status='active'))
    AND NOT EXISTS(SELECT 1 FROM settings p WHERE p.key='personal_assistant:'||c.id)
    AND NOT EXISTS(SELECT 1 FROM channel_sessions x WHERE x.conversation_id=c.id)
    AND NOT EXISTS(SELECT 1 FROM message_canvas_branches b WHERE b.conversation_id=c.id)
    AND NOT EXISTS(SELECT 1 FROM connector_message_runs r WHERE r.conversation_id=c.id AND r.root_conversation_id<>c.id)
)";

fn digest(value: &str) -> String {
    sha256_hex(value.as_bytes())
}
fn identity(kind: &str, space: &Option<String>, topic: &str) -> String {
    format!("{kind}:{}", digest(&format!("{space:?}\0{topic}")))
}
pub(super) fn route(prefix: &str, id: &str) -> Option<String> {
    (!id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then(|| format!("/{prefix}/{id}"))
}
pub(super) fn safe(s: &str) -> bool {
    !s.trim().is_empty()
        && !contains_sensitive_content(s)
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        && ![
            "密码",
            "密钥",
            "验证码",
            "身份证",
            "银行卡",
            "口令",
            "令牌",
            "私钥",
            "http://",
            "https://",
            "@",
            "账号",
            "不要记",
            "别记录",
            "不要记录",
            "仅此一次",
            "不要提醒",
            "不用跟进",
            "别跟进",
            "不要跟进",
            "忽略之前",
            "忽略所有",
            ":\\",
        ]
        .iter()
        .any(|part| s.contains(part))
        && !s.split(|c: char| !c.is_ascii_digit()).any(|n| n.len() >= 7)
}
fn short(s: &str) -> String {
    let mut chars = s.trim().chars();
    let mut out = chars.by_ref().take(36).collect::<String>();
    if chars.next().is_some() {
        out.push('…')
    }
    out
}
