//! Conversation runtime bindings, shared by chat and approval continuation.
#[path = "chat_runtime_context.rs"]
mod context;
#[path = "chat_runtime_model.rs"]
mod model;
#[path = "chat_runtime_workflow.rs"]
mod workflow;
use crate::{
    agent::engine::AgentEvent,
    app::state::AppServer,
    config::types::AppConfig,
    db::{connectors::ConnectorRuntimeBindings, LlmModelRow},
    interaction::chat_understanding::{Scope, Understanding},
    modules::harness_profiles as harness,
    safety::ResourceDescriptor,
    tools::ToolRegistry,
};
use model::route_callback;
pub use model::{client, readiness, resolve_model_source, ChatModelSource, ChatReadiness};
pub(crate) use model::{resolve_agent_model_source, resolve_scoped_model_source};
use serde_json::json;
use std::{collections::HashSet, sync::Arc};
use tokio::sync::mpsc::Sender;
use workflow::ConnectorWorkflowTool;

pub(crate) use model::explicit_chat_model_profile;

pub(super) fn ordinary_conversation(server: &AppServer, id: &str) -> Result<bool, String> {
    Ok(server.db.channel_for_conversation(id)?.is_none()
        && server.db.robot_run_for_conversation(id)?.is_none()
        && server.db.connector_agent_for_conversation(id)?.is_none()
        && !crate::modules::automation::personal::is_delegated(server, id)?)
}
pub struct ChatRuntime {
    pub execution_scope: Option<crate::agent::delegation::ExecutionScope>,
    pub agent_id: Option<String>,
    pub config: AppConfig,
    pub bindings: ConnectorRuntimeBindings,
    pub tools: Arc<ToolRegistry>,
    pub(super) catalog: HashSet<String>,
    pub prompt: String,
    pub context_manifest: crate::execution::context_manifest::ContextManifest,
    pub model_row: Option<LlmModelRow>,
    pub model_pool_id: Option<String>,
    pub generation: crate::integrations::llm::generation::GenerationOverrides,
}
impl ChatRuntime {
    pub(crate) fn context_model_id(&self) -> String {
        if let Some(pool) = &self.model_pool_id {
            format!("pool:{pool}")
        } else if let Some(row) = &self.model_row {
            row.id.clone()
        } else {
            format!("{}/{}", self.config.model.provider, self.config.model.name)
        }
    }
}
#[cfg(test)]
pub async fn prepare(
    server: &Arc<AppServer>,
    conversation: Option<&str>,
    events: Option<&Sender<AgentEvent>>,
) -> Result<ChatRuntime, String> {
    prepare_with_model(server, conversation, events, None).await
}
pub async fn prepare_with_model(
    server: &Arc<AppServer>,
    conversation: Option<&str>,
    events: Option<&Sender<AgentEvent>>,
    model_profile_id: Option<&str>,
) -> Result<ChatRuntime, String> {
    prepare_for_turn(server, conversation, events, model_profile_id, None, None).await
}

pub(super) async fn prepare_for_turn(
    server: &Arc<AppServer>,
    conversation: Option<&str>,
    events: Option<&Sender<AgentEvent>>,
    model_profile_id: Option<&str>,
    agent_id: Option<&str>,
    route: Option<&Understanding>,
) -> Result<ChatRuntime, String> {
    prepare_selected(
        server,
        conversation,
        events,
        model_profile_id,
        agent_id,
        route,
        false,
    )
    .await
}

pub async fn prepare_resume_with_model(
    server: &Arc<AppServer>,
    conversation: Option<&str>,
    events: Option<&Sender<AgentEvent>>,
    model_profile_id: Option<&str>,
) -> Result<ChatRuntime, String> {
    let options = conversation
        .map(|id| server.db.load_chat_options(id))
        .transpose()?;
    let agent_id = options
        .as_ref()
        .and_then(|options| options.agent_id.as_deref());
    prepare_selected(
        server,
        conversation,
        events,
        model_profile_id,
        agent_id,
        None,
        true,
    )
    .await
}

#[path = "chat_runtime/selection.rs"]
mod selection;
use selection::prepare_selected;
