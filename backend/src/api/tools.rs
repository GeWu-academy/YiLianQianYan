// ============================================================
// Tools API handler
// ============================================================

use axum::{extract::State, Json};
use std::sync::Arc;

use crate::app::state::AppServer;
use crate::tools::trait_def::ToolInfo;

pub async fn list_handler(State(server): State<Arc<AppServer>>) -> Json<Vec<ToolInfo>> {
    use crate::tools::Tool;
    let mut catalog = server.build_agent_tool_registry().await.list_tools();
    catalog.push(crate::tools::schedule_todo::ScheduleTodo(Arc::downgrade(&server)).to_info());
    Json(catalog)
}
