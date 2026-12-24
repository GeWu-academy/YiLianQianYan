use super::*;
use crate::{
    agent::verifier::{VerificationResult, Verifier},
    config::types::{ModelConfig, PermissionMode, SandboxConfig, SandboxProfile},
    integrations::secret::{InMemorySecretStore, SecretResolver},
    tools::{Tool, ToolResult},
};
use async_trait::async_trait;
use axum::{extract::State, http::header::CONTENT_TYPE, routing::post, Json, Router};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct KeyboardFixture(Arc<AtomicUsize>);

#[async_trait]
impl Tool for KeyboardFixture {
    fn name(&self) -> &str {
        "keyboard"
    }
    fn description(&self) -> &str {
        "Controlled keyboard fixture; no desktop input"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object"})
    }
    async fn execute(&self, _: Value) -> ToolResult {
        self.0.fetch_add(1, Ordering::SeqCst);
        ToolResult::success("input action accepted")
    }
}

struct DownloadFixture(Arc<AtomicUsize>, std::path::PathBuf);
#[async_trait]
impl Tool for DownloadFixture {
    fn name(&self) -> &str {
        "bash"
    }
    fn description(&self) -> &str {
        "Inert download fixture"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object"})
    }
    async fn execute(&self, args: Value) -> ToolResult {
        self.0.fetch_add(1, Ordering::SeqCst);
        ToolResult::success(match args["command"].as_str() {
            Some("probe") => "CODE 403",
            Some("decode") => {
                let path = self.1.join("a.png");
                image::RgbImage::new(2, 3).save(&path).unwrap();
                return ToolResult::success(json!({"path":"a.png","bytes":path.metadata().unwrap().len(),"width":2,"height":3}).to_string());
            }
            _ => "CODE 200 <html>",
        })
    }
}

struct FixtureVerifier(bool);

#[async_trait]
impl Verifier for FixtureVerifier {
    async fn verify(&self, _: &str, _: &Value, _: &ToolResult) -> VerificationResult {
        if self.0 {
            VerificationResult::success("fixture operation observed", None)
        } else {
            VerificationResult::failure("target still unavailable", None)
        }
    }
}

struct ScriptedModel {
    rounds: Vec<Vec<Value>>,
    requests: AtomicUsize,
}

async fn model(
    State(model): State<Arc<ScriptedModel>>,
    Json(body): Json<Value>,
) -> impl axum::response::IntoResponse {
    let messages: Vec<crate::integrations::llm::types::ChatMessage> =
        serde_json::from_value(body["messages"].clone()).unwrap();
    super::super::state::tool_protocol::validate(&messages).unwrap();
    let index = model.requests.fetch_add(1, Ordering::SeqCst);
    let (delta, finish) = if let Some(answer) = model
        .rounds
        .get(index)
        .and_then(|r| r.first())
        .and_then(|a| a.get("fixture_answer"))
    {
        (json!({"content":answer}), "stop")
    } else if let Some(round) = model.rounds.get(index) {
        let calls: Vec<Value> = round
            .iter()
            .enumerate()
            .map(|(offset, args)| {
                let name = args["fixture_tool"].as_str().unwrap_or("keyboard");
                let args = args.get("fixture_args").unwrap_or(args);
                json!({
                    "index":offset,"id":format!("call-{index}-{offset}"),"type":"function",
                    "function":{"name":name,"arguments":args.to_string()}
                })
            })
            .collect();
        (json!({"tool_calls":calls}), "tool_calls")
    } else {
        let answer = if messages
            .iter()
            .any(|m| m.role == "user" && m.content.as_deref() == Some("下载一张图"))
        {
            "已下载 a.png"
        } else {
            "Operation sequence finished"
        };
        (json!({"content":answer}), "stop")
    };
    (
        [(CONTENT_TYPE, "text/event-stream")],
        format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({
                "id":format!("response-{index}"),
                "choices":[{"index":0,"delta":delta,"finish_reason":finish}],
                "usage":{"prompt_tokens":20,"completion_tokens":10,"total_tokens":30}
            })
        ),
    )
}

struct Scenario {
    outcome: Result<RunOutcome, String>,
    state: AgentState,
    executed: usize,
    requests: usize,
    events: Vec<AgentEvent>,
}

async fn run(rounds: Vec<Vec<Value>>, verified: bool, cancelled: bool) -> Scenario {
    let mut state = AgentState::new("Execute the requested operations, then respond.".into());
    state.add_user_message("Run the keyboard action sequence".into());
    run_with_state(rounds, verified, cancelled, state).await
}

async fn run_with_state(
    rounds: Vec<Vec<Value>>,
    verified: bool,
    cancelled: bool,
    state: AgentState,
) -> Scenario {
    run_in_conversation(rounds, verified, cancelled, state, "loop-fixture", false).await
}

async fn run_in_conversation(
    rounds: Vec<Vec<Value>>,
    verified: bool,
    cancelled: bool,
    mut state: AgentState,
    conversation: &str,
    ask_only: bool,
) -> Scenario {
    let model_state = Arc::new(ScriptedModel {
        rounds,
        requests: AtomicUsize::new(0),
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/chat/completions", post(model))
        .with_state(Arc::clone(&model_state));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = LlmClient::new(
        &ModelConfig {
            provider: "lmstudio".into(),
            name: "tool-loop-fixture".into(),
            base_url: format!("http://{address}"),
            api_key: String::new(),
            api_key_env: String::new(),
            api_key_ref: None,
            invoke_timeout_ms: 5000,
            ..ModelConfig::default()
        },
        Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new()))),
    );
    let count = Arc::new(AtomicUsize::new(0));
    let mut registry = ToolRegistry::new();
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    if conversation == "evidence-fixture" {
        registry.turn_intent = Some("evidence_choice");
        registry.register(Arc::new(evidence::Search(Arc::clone(&count))));
    } else if ask_only {
        registry.register(Arc::new(super::super::user_input::AskUserTool));
    } else {
        if state.input == "下载一张图" {
            std::fs::create_dir(&root).unwrap();
            registry.register(Arc::new(DownloadFixture(Arc::clone(&count), root.clone())));
        }
        registry.register(Arc::new(KeyboardFixture(Arc::clone(&count))));
    }
    let registry = Arc::new(registry);
    let mut config = AppConfig::default();
    // Only the inert test keyboard is authorized here; production approval stays intact.
    config.permissions.mode = if ask_only {
        PermissionMode::FullApproval
    } else {
        PermissionMode::FullAccess
    };
    let gateway = SecurityExecutionGateway::with_sandbox_registry_and_verifier(
        SandboxConfig {
            profile: SandboxProfile::Open,
            writable_paths: vec![],
            denied_write_paths: vec![],
        },
        if root.exists() {
            root.as_path()
        } else {
            std::path::Path::new(".")
        },
        Arc::clone(&registry),
        Arc::new(FixtureVerifier(verified)),
    )
    .with_permissions_config(Arc::new(parking_lot::RwLock::new(config.clone())))
    .with_db(Arc::new(
        crate::db::Database::new(std::path::Path::new(":memory:")).unwrap(),
    ));
    let token = CancellationToken::new();
    if cancelled {
        token.cancel();
    }
    let (sender, mut receiver) = tokio::sync::mpsc::channel(512);
    let approvals = ApprovalStore::new();
    let outcome = run_react_loop_with_channel(
        &mut state,
        &client,
        &registry,
        &approvals,
        &gateway,
        &config,
        conversation,
        &token,
        &sender,
        &LogBuffer::new(64),
    )
    .await;
    server.abort();
    if root.exists() {
        let _ = std::fs::remove_file(root.join("a.png"));
        std::fs::remove_dir(root).unwrap();
    }
    assert!(approvals.list_pending().is_empty());
    let mut events = Vec::new();
    while let Ok(event) = receiver.try_recv() {
        events.push(event);
    }
    if !matches!(&outcome, Ok(RunOutcome::WaitingInput { .. })) {
        super::super::state::tool_protocol::validate(&state.messages).unwrap();
    }
    Scenario {
        outcome,
        state,
        executed: count.load(Ordering::SeqCst),
        requests: model_state.requests.load(Ordering::SeqCst),
        events,
    }
}

#[path = "loop_policy_tests/dispatch.rs"]
mod dispatch;
#[path = "loop_policy_tests/evidence.rs"]
mod evidence;
