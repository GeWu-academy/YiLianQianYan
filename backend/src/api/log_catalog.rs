use crate::app::state::AppServer;
use axum::{
    extract::{MatchedPath, Request, State},
    middleware::Next,
    response::Response,
};
use std::sync::Arc;

pub(super) const MODULES: &[(&str, &str)] = &[
    ("chat", "聊天与角色"),
    ("tools", "工具执行"),
    ("models", "模型与语音"),
    ("spaces", "空间与文件"),
    ("knowledge", "资料库"),
    ("memory", "记忆"),
    ("tasks", "任务与自动化"),
    ("desktop", "桌面与浏览器"),
    ("connections", "连接与扩展"),
    ("permissions", "权限与审批"),
    ("settings", "设置与账号"),
    ("system", "系统服务"),
    ("other", "其他来源"),
];

pub(super) fn module(source: &str) -> (&'static str, &'static str) {
    let group = match source {
        "agent" | "agents" | "chat" | "conversations" | "message-canvas" => "chat",
        "verify" | "tool" | "tools" => "tools",
        "llm" | "models" | "voice" | "providers" => "models",
        "workspaces" | "pages" | "resources" | "resource-bindings" | "artifacts" | "outputs"
        | "spaces" => "spaces",
        "knowledge" | "knowledge-collections" | "documents" => "knowledge",
        "memories" | "memory" => "memory",
        "automations" | "tasks" | "goals" | "task-graphs" | "workflows" | "proofloop" => "tasks",
        "browser" | "desktop" | "software" | "desktop-workbench" | "workbench" => "desktop",
        "connectors" | "channels" | "plugins" | "capabilities" | "skills" | "mcp" => "connections",
        "safety" | "security" | "approvals" | "permissions" => "permissions",
        "settings" | "profile" | "account" | "onboarding" => "settings",
        "api" | "system" => "system",
        id => id,
    };
    MODULES
        .iter()
        .copied()
        .find(|(id, _)| *id == group)
        .unwrap_or(("other", "其他来源"))
}

pub(super) fn severity(level: &str) -> &'static str {
    match level.to_ascii_lowercase().as_str() {
        "critical" | "fatal" | "error" => "error",
        "warning" | "warn" => "warn",
        "trace" | "debug" => "debug",
        _ => "info",
    }
}

pub async fn record_module_action(
    State(server): State<Arc<AppServer>>,
    req: Request,
    next: Next,
) -> Response {
    // Only the router's static template is recorded. URL parameters, query strings and bodies can contain user data.
    let template = req
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_owned());
    let method = req.method().clone();
    let response = next.run(req).await;
    let Some(path) = template else {
        return response;
    };
    let domain = path
        .trim_start_matches("/api/")
        .trim_start_matches("v1/")
        .split('/')
        .next()
        .unwrap_or_default();
    if matches!(domain, "logs" | "presence" | "events") {
        return response;
    }
    let (group, _) = module(domain);
    let status = response.status();
    let read_detail = matches!(
        path.rsplit('/').next(),
        Some("download" | "content" | "preview" | ":id" | ":document")
    );
    let mutation = !matches!(method.as_str(), "GET" | "OPTIONS" | "HEAD");
    if group != "other" && (mutation || read_detail || !status.is_success()) {
        let level = if status.is_server_error() {
            "error"
        } else if status.is_client_error() {
            "warn"
        } else if mutation {
            "info"
        } else {
            "debug"
        };
        server.log_buffer.push(
            level,
            domain,
            &format!("{} {} · HTTP {}", method, path, status.as_u16()),
        );
    }
    response
}
