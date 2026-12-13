// ============================================================
// Logs API — GET /api/logs (retrieve in-memory application logs)
// ============================================================

use axum::{
    extract::{Query, State},
    Json,
};
use std::sync::Arc;

use crate::app::state::{AppServer, LogEntry};
use crate::safety::redact_error;
use std::collections::{BTreeMap, BTreeSet};

#[path = "log_catalog.rs"]
mod catalog;
pub use catalog::record_module_action;

#[path = "tool_logs.rs"]
mod tool_logs;
pub use tool_logs::get_tool_logs;

#[derive(Default, serde::Deserialize)]
pub struct LogsQuery {
    /// Max number of recent log entries to return (default 200)
    pub count: Option<usize>,
    /// Filter by level (e.g. "error", "warn")
    pub level: Option<String>,
    /// Filter by source (e.g. "tool", "api", "agent")
    pub source: Option<String>,
    /// If true, drain (consume) all logs from the buffer (default false)
    pub drain: Option<bool>,
    pub module: Option<String>,
    pub severity: Option<String>,
    pub q: Option<String>,
}

#[derive(serde::Serialize)]
pub struct LogsResponse {
    pub entries: Vec<ClassifiedLog>,
    pub modules: Vec<ModuleCount>,
    pub total: usize,
    pub sources: Vec<String>,
    pub levels: Vec<String>,
}

#[derive(serde::Serialize)]
pub struct ClassifiedLog {
    #[serde(flatten)]
    entry: LogEntry,
    module: &'static str,
    severity: &'static str,
}
#[derive(serde::Serialize)]
pub struct ModuleCount {
    id: &'static str,
    label: &'static str,
    count: usize,
}

/// GET /api/logs — return recent application log entries
pub async fn get_logs(
    State(server): State<Arc<AppServer>>,
    Query(params): Query<LogsQuery>,
) -> Json<LogsResponse> {
    let raw = if params.drain.unwrap_or(false) {
        server.log_buffer.drain()
    } else {
        server.log_buffer.recent(usize::MAX)
    };

    Json(filter_logs(raw, &params))
}

fn filter_logs(raw: Vec<LogEntry>, params: &LogsQuery) -> LogsResponse {
    let sources = raw
        .iter()
        .map(|entry| entry.source.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let levels = raw
        .iter()
        .map(|entry| entry.level.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    let query = params
        .q
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let mut counts = BTreeMap::new();
    let mut filtered = Vec::new();
    for mut entry in raw {
        let (module, label) = catalog::module(&entry.source);
        let severity = catalog::severity(&entry.level);
        *counts.entry(module).or_insert(0) += 1;
        if params
            .module
            .as_deref()
            .is_some_and(|value| value != module)
            || params
                .severity
                .as_deref()
                .is_some_and(|value| value != severity)
            || params
                .level
                .as_ref()
                .is_some_and(|value| *value != entry.level)
            || params
                .source
                .as_ref()
                .is_some_and(|value| *value != entry.source)
        {
            continue;
        }
        entry.message = redact_error(&entry.message);
        if query.is_empty()
            || [
                entry.message.as_str(),
                entry.source.as_str(),
                label,
                module,
                severity,
            ]
            .iter()
            .any(|value| value.to_lowercase().contains(&query))
        {
            filtered.push(ClassifiedLog {
                entry,
                module,
                severity,
            });
        }
    }
    let total = filtered.len();
    filtered.drain(..total.saturating_sub(params.count.unwrap_or(200)));
    let modules = catalog::MODULES
        .iter()
        .map(|&(id, label)| ModuleCount {
            id,
            label,
            count: counts.get(id).copied().unwrap_or(0),
        })
        .collect();
    LogsResponse {
        entries: filtered,
        modules,
        total,
        sources,
        levels,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_before_limiting_and_keeps_source_facets() {
        let entries = ["tool", "api", "api"]
            .into_iter()
            .enumerate()
            .map(|(index, source)| LogEntry {
                timestamp: index as i64,
                level: "error".into(),
                source: source.into(),
                message: "failure".into(),
            })
            .collect();
        let result = filter_logs(
            entries,
            &LogsQuery {
                count: Some(1),
                level: None,
                source: Some("tool".into()),
                ..Default::default()
            },
        );
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].entry.source, "tool");
        assert_eq!(result.total, 1);
        assert_eq!(result.sources, vec!["api", "tool"]);
    }

    #[test]
    fn matches_module_text_and_severity_before_windowing() {
        let entries = ["needle", "later 1", "later 2"]
            .into_iter()
            .map(|message| LogEntry {
                timestamp: 1,
                level: "tool".into(),
                source: "tool".into(),
                message: message.into(),
            })
            .collect();
        let result = filter_logs(
            entries,
            &LogsQuery {
                count: Some(1),
                module: Some("tools".into()),
                severity: Some("info".into()),
                q: Some("NEEDLE".into()),
                ..Default::default()
            },
        );
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].entry.level, "tool");
        assert_eq!(result.entries[0].entry.message, "needle");
        assert_eq!(
            result
                .modules
                .iter()
                .find(|m| m.id == "tools")
                .unwrap()
                .count,
            3
        );
    }
    #[test]
    fn redacts_sensitive_log_messages() {
        let result = filter_logs(
            vec![LogEntry {
                timestamp: 0,
                level: "error".into(),
                source: "tool".into(),
                message: "Authorization: Bearer fixture-secret".into(),
            }],
            &LogsQuery {
                count: None,
                level: None,
                source: None,
                ..Default::default()
            },
        );
        assert!(!result.entries[0].entry.message.contains("fixture-secret"));
    }
}

/// POST /api/logs — push a log entry from the frontend or subsystem
#[derive(serde::Deserialize)]
pub struct PushLogRequest {
    pub level: String,
    pub source: String,
    pub message: String,
}

pub async fn push_log(
    State(server): State<Arc<AppServer>>,
    Json(body): Json<PushLogRequest>,
) -> Json<serde_json::Value> {
    server
        .log_buffer
        .push(&body.level, &body.source, &body.message);
    Json(serde_json::json!({"status": "ok"}))
}
