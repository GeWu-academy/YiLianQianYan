//! Profile-local follow-up state. All writers take the same per-server lock.
pub(crate) mod continuity;
mod control;
pub(crate) mod day;
mod dialogue;
mod discovery;
mod initiative;
#[cfg(test)]
mod initiative_tests;
#[cfg(test)]
mod tests;
mod worker;
use crate::app::state::AppServer;
pub(crate) use control::{change, Command};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc};
use tokio_util::sync::CancellationToken;
pub(crate) use worker::start;

const SOURCES: [&str; 8] = [
    "conversation",
    "project",
    "habit",
    "interest",
    "files",
    "research",
    "review",
    "software",
];
#[derive(Default)]
pub(crate) struct Runtime {
    // Only the resolver can issue a correction. One pending binding per conversation.
    pub(crate) agenda_requests:
        parking_lot::Mutex<HashMap<String, crate::tools::schedule_todo::Pending>>,
    lock: tokio::sync::Mutex<()>,
    running: parking_lot::Mutex<Option<(String, CancellationToken)>>,
    wake: tokio::sync::Notify,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Settings {
    enabled: bool,
    paused: bool,
    dialogue: bool,
    idle_review: bool,
    model_review: bool,
    sources: Vec<String>,
    daily_limit: u8,
    idle_minutes: u16,
    quiet_start: u8,
    quiet_end: u8,
    tone: String,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            paused: false,
            dialogue: true,
            idle_review: true,
            model_review: false,
            sources: SOURCES.iter().map(|s| s.to_string()).collect(),
            daily_limit: 4,
            idle_minutes: 5,
            quiet_start: 23,
            quiet_end: 8,
            tone: "balanced".into(),
        }
    }
}
impl Settings {
    fn active(&self) -> bool {
        self.enabled && !self.paused
    }
    fn accepts(&self, kind: &str) -> bool {
        kind == "manual" || self.sources.iter().any(|s| s == kind)
    }
    fn validate(&self) -> Result<(), String> {
        if !(1..=12).contains(&self.daily_limit)
            || !(1..=120).contains(&self.idle_minutes)
            || self.quiet_start >= 24
            || self.quiet_end >= 24
            || !matches!(self.tone.as_str(), "balanced" | "brief" | "companion")
            || self.sources.iter().any(|s| !SOURCES.contains(&s.as_str()))
        {
            return Err("请检查复盘次数、时间和关注范围".into());
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Finding {
    key: String,
    fingerprint: String,
    kind: String,
    workspace_id: Option<String>,
    title: String,
    evidence: String,
    action: String,
    next: String,
    route: Option<String>,
    priority: u8,
}
#[derive(Clone, Serialize, Deserialize)]
struct Goal {
    id: String,
    #[serde(flatten)]
    finding: Finding,
    status: String,
    muted: bool,
    created_at: i64,
    updated_at: i64,
    conversation_id: Option<String>,
    review: Option<String>,
    automation_id: Option<String>,
    #[serde(default)]
    later_until: i64,
    #[serde(default)]
    joined: bool,
}
impl Goal {
    fn open(&self) -> bool {
        !matches!(self.status.as_str(), "done" | "stopped")
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Activity {
    id: String,
    goal_id: String,
    title: String,
    summary: String,
    at: i64,
    kind: String,
}
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct State {
    #[serde(default)]
    daily: day::Book,
    settings: Settings,
    goals: Vec<Goal>,
    events: Vec<Activity>,
    last_checked_at: Option<i64>,
    used_today: u8,
    activity: String,
    #[serde(default)]
    day: String,
    #[serde(default)]
    last_review: i64,
    #[serde(default)]
    last_message: i64,
    #[serde(default)]
    spoken: HashMap<String, String>,
    #[serde(default)]
    corrections: HashMap<String, String>,
    #[serde(default)]
    suspended: HashMap<String, u64>,
    #[serde(default)]
    receipts: HashMap<String, String>,
    #[serde(skip)]
    present: std::collections::HashSet<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    invitation: Option<initiative::Invitation>,
    #[serde(default)]
    home_after: i64,
    #[serde(default)]
    last_personal_chat: String,
}
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
impl State {
    fn read(server: &AppServer) -> Result<Self, String> {
        let raw: Option<String> = server
            .db
            .conn()
            .query_row(
                "SELECT payload FROM proactive_activity WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let mut value: Self = match raw {
            Some(s) => serde_json::from_str(&s).map_err(err)?,
            None => Self::default(),
        };
        let day = chrono::Local::now().date_naive().to_string();
        if value.day != day {
            value.day = day;
            value.used_today = 0;
        }
        value.activity = worker::activity(server, &value.settings).into();
        Ok(value)
    }
    fn save(&self, server: &AppServer) -> Result<(), String> {
        let encoded = serde_json::to_string(self).map_err(err)?;
        server.db.conn().execute("INSERT INTO proactive_activity VALUES(1,?1) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload",[encoded]).map_err(err)?;
        Ok(())
    }
    fn record(&mut self, i: usize, kind: &str, summary: impl Into<String>, at: i64) {
        let g = &mut self.goals[i];
        g.updated_at = at;
        self.events.insert(
            0,
            Activity {
                id: id(),
                goal_id: g.id.clone(),
                title: g.finding.title.clone(),
                kind: kind.into(),
                summary: summary.into(),
                at,
            },
        );
        self.events.truncate(500);
    }
    fn eligible(&self, g: &Goal) -> bool {
        g.finding.kind == "manual"
            || self.settings.accepts(&g.finding.kind)
                && self.present.contains(&g.finding.fingerprint)
    }
    fn absorb(&mut self, f: Finding, at: i64) -> Option<usize> {
        if let Some(i) = self.goals.iter().position(|g| {
            g.finding.key == f.key
                && g.finding.workspace_id == f.workspace_id
                && g.finding.kind == f.kind
        }) {
            let g = &mut self.goals[i];
            if !g.open() || g.finding.fingerprint == f.fingerprint {
                return None;
            }
            g.finding = f;
            g.status = "tracking".into();
            g.review = None;
            g.joined = false;
            self.record(i, "updated", "有新的依据，已合并到原目标", at);
            return Some(i);
        }
        let i = self.goals.len();
        let summary = f.action.clone();
        self.goals.push(Goal {
            id: id(),
            finding: f,
            status: "tracking".into(),
            muted: false,
            created_at: at,
            updated_at: at,
            conversation_id: None,
            review: None,
            automation_id: None,
            later_until: 0,
            joined: false,
        });
        self.record(i, "created", summary, at);
        Some(i)
    }
    fn snapshot(mut self) -> Self {
        self.goals
            .sort_by_key(|g| std::cmp::Reverse((g.open(), g.updated_at, g.finding.priority)));
        self
    }
}

pub(crate) async fn snapshot(server: &AppServer) -> Result<State, String> {
    let _guard = server.proactive.lock.lock().await;
    Ok(State::read(server)?.snapshot())
}
