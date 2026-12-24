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
    let (delta, finish) = if let Some(round) = model.rounds.get(index) {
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
    if ask_only {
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

#[tokio::test]
async fn unoffered_builtins_do_not_trigger_approval_or_start_events() {
    let mut state = AgentState::new("test".into());
    state.add_user_message("只给建议".into());
    let result=run_in_conversation(vec![vec![
        json!({"fixture_tool":"open_application","fixture_args":{"application":"Windows 计算器"}}),
        json!({"fixture_tool":"open_url","fixture_args":{"url":"https://example.org/"}}),
        json!({"fixture_tool":"unregistered_tool","fixture_args":{}}),
    ]],true,false,state,"loop-fixture",true).await;
    assert!(matches!(result.outcome, Ok(RunOutcome::Done { .. })));
    assert_eq!(result.executed, 0);
    assert!(result
        .events
        .iter()
        .all(|e| !matches!(e.event_type.as_str(), "approval_required" | "tool_start")));
    assert_eq!(
        result
            .events
            .iter()
            .filter(|e| e.event_type == "tool_end" && e.status.as_deref() == Some("not_executed"))
            .count(),
        3
    );
    let results: Vec<_> = result
        .state
        .messages
        .iter()
        .filter(|m| m.role == "tool")
        .collect();
    assert_eq!(results.len(), 3);
    assert!(results
        .iter()
        .all(|m| m.content.as_deref().unwrap().contains("tool_not_offered")));
}

#[tokio::test]
async fn unoffered_question_neither_parks_the_turn_nor_runs_sibling_actions() {
    let ask =
        json!({"fixture_tool":"ask_user","fixture_args":{"title":"请确认资料范围","kind":"text"}});
    let result = run(
        vec![vec![json!({"action":"press","key":"Enter"}), ask.clone()]],
        true,
        false,
    )
    .await;
    assert!(matches!(result.outcome, Ok(RunOutcome::Done { .. })));
    assert_eq!(result.executed, 0);
    assert_eq!(
        result
            .state
            .messages
            .iter()
            .filter(|m| m.role == "tool")
            .count(),
        2
    );

    let mut state = AgentState::new("test".into());
    state.add_user_message("请先询问资料范围".into());
    let normal =
        run_in_conversation(vec![vec![ask]], true, false, state, "loop-fixture", true).await;
    assert!(
        matches!(normal.outcome,Ok(RunOutcome::WaitingInput{tool_call_id,..}) if tool_call_id=="call-0-0")
    );
}

#[tokio::test]
async fn read_only_supplement_uses_the_effective_model_scope_and_loop_guard() {
    let db = crate::db::Database::new(std::path::Path::new(":memory:")).unwrap();
    let conversation = db.create_conversation("steered").unwrap().id;
    let turn = db
        .accept_conversation_turn(&crate::db::MessageRow {
            id: "steered-user".into(),
            conversation_id: conversation.clone(),
            role: "user".into(),
            content: "执行操作".into(),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
            tool_result: None,
            created_at: 1,
        })
        .unwrap();
    let steering = Arc::new(super::super::steering::Steering::new(
        conversation.clone(),
        turn.clone(),
        CancellationToken::new(),
    ));
    assert!(steering
        .submit(&db, &conversation, &turn, "先别执行，只读")
        .is_ok());
    let mut state = AgentState::new("test".into());
    state.add_user_message("执行操作".into());
    let result = steering
        .run(run_in_conversation(
            vec![vec![json!({"action":"press","key":"Enter"})]; 4],
            true,
            false,
            state,
            &conversation,
            false,
        ))
        .await;
    assert_eq!(result.executed, 0);
    assert_eq!(result.requests, 3);
    assert!(result.outcome.err().unwrap().contains("连续 3 次未成功"));
    assert_eq!(result.state.messages.iter().filter(|m|m.role=="tool" && m.content.as_deref().unwrap().contains("user_read_only")).count(),3);
}

#[tokio::test]
async fn draft_receipt_finishes_before_the_model_can_claim_delivery() {
    use crate::integrations::llm::types::{ToolCall, ToolCallFunction};
    let mut state = AgentState::new("test".into());
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("请在微信输入测试文字，先别发".into());
    state.add_assistant_message(
        None,
        Some(vec![ToolCall {
            id: "draft".into(),
            call_type: "function".into(),
            function: ToolCallFunction {
                name: "software_wechat_draft".into(),
                arguments: json!({"value":"测试文字"}).to_string(),
            },
        }]),
    );
    state.add_tool_result(
        "draft".into(),
        "software_wechat_draft".into(),
        "WECHAT_DRAFT_VERIFIED\n{}".into(),
    );
    let run = run_with_state(vec![], true, false, state).await;
    assert_eq!(run.requests, 0);
    assert_eq!(run.executed, 0);
    let Ok(RunOutcome::Done { output }) = run.outcome else {
        panic!("a verified draft should finish")
    };
    assert!(output.contains("草稿") && output.contains("未发送"));
    assert_eq!(run.state.output, output);
    assert_eq!(
        run.state.messages.last().unwrap().content.as_ref(),
        Some(&output)
    );
    assert!(run.events.iter().all(|event| event.event_type != "token"));
    assert_eq!(run.events.last().unwrap().result.as_ref(), Some(&output));
}

#[tokio::test]
async fn ordinary_wechat_question_keeps_normal_streaming_and_sends_no_input() {
    let mut state = AgentState::new("test".into());
    state.add_user_message("你是否可以监管我的微信？不用输入任何内容。".into());
    let run = run_with_state(vec![], true, false, state).await;
    assert_eq!((run.requests, run.executed), (1, 0));
    assert!(run.events.iter().any(|event| event.event_type == "token"));
    assert!(matches!(run.outcome, Ok(RunOutcome::Done { .. })));
}

fn navigation_actions() -> Vec<Value> {
    vec![
        json!({"action":"combo","keys":["ctrl","l"]}),
        json!({"action":"type","text":"https://example.com","target_application":"Edge"}),
        json!({"action":"press","key":"Enter"}),
        json!({"action":"press","key":"Down"}),
    ]
}

#[tokio::test]
async fn keyboard_navigation_completes_across_separate_model_rounds_and_a_single_batch() {
    for rounds in [
        navigation_actions()
            .into_iter()
            .map(|args| vec![args])
            .collect(),
        vec![navigation_actions()],
    ] {
        let scenario = run(rounds, true, false).await;
        assert!(matches!(scenario.outcome, Ok(RunOutcome::Done { .. })));
        assert_eq!(scenario.executed, 4);
        assert_eq!(
            scenario
                .events
                .iter()
                .filter(|event| event.event_type == "tool_end")
                .count(),
            4
        );
    }
}

#[tokio::test]
async fn nested_execution_does_not_apply_or_close_the_parent_steering_mailbox() {
    let db = crate::db::Database::new(std::path::Path::new(":memory:")).unwrap();
    let conversation = db.create_conversation("parent").unwrap().id;
    let turn = db
        .accept_conversation_turn(&crate::db::MessageRow {
            id: "parent-user".into(),
            conversation_id: conversation.clone(),
            role: "user".into(),
            content: "保留原任务上下文".into(),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
            tool_result: None,
            created_at: 1,
        })
        .unwrap();
    let steering = Arc::new(super::super::steering::Steering::new(
        conversation.clone(),
        turn.clone(),
        CancellationToken::new(),
    ));
    let child = steering
        .run(async {
            let child = run(vec![], true, false).await;
            assert!(steering
                .submit(&db, &conversation, &turn, "回复用中文")
                .is_ok());
            child
        })
        .await;
    assert!(matches!(child.outcome, Ok(RunOutcome::Done { .. })));
    assert!(child
        .events
        .iter()
        .all(|event| event.event_type != "steering_applied"));
    assert!(steering.pending());
}

#[tokio::test]
async fn successful_identical_keypresses_can_repeat_more_than_three_times() {
    let scenario = run(
        vec![vec![json!({"action":"press","key":"Down"})]; 8],
        true,
        false,
    )
    .await;
    assert!(matches!(scenario.outcome, Ok(RunOutcome::Done { .. })));
    assert_eq!(scenario.executed, 8);
}

#[tokio::test]
async fn identical_verification_failures_stop_after_recording_three_executed_results() {
    let scenario = run(
        vec![vec![json!({"action":"press","key":"Enter"})]; 5],
        false,
        false,
    )
    .await;
    assert!(scenario.outcome.err().unwrap().contains("连续 3 次未成功"));
    assert_eq!(scenario.executed, 3);
    assert_eq!(scenario.requests, 3);
    assert_eq!(
        scenario
            .events
            .iter()
            .filter(|event| event.event_type == "verification"
                && event.verification_success == Some(false))
            .count(),
        3
    );
    assert_eq!(
        scenario
            .state
            .messages
            .iter()
            .filter(|message| message.role == "tool")
            .count(),
        3
    );
    let first_result = scenario
        .state
        .messages
        .iter()
        .find(|message| message.role == "tool")
        .and_then(|message| message.content.as_deref())
        .unwrap();
    assert!(first_result.contains("target still unavailable"));
    assert!(first_result.contains("input action accepted"));
}

#[tokio::test]
async fn successful_repetition_still_obeys_the_total_round_limit() {
    let scenario = run(
        vec![vec![json!({"action":"press","key":"Down"})]; MAX_ITERATIONS + 1],
        true,
        false,
    )
    .await;
    assert!(scenario.outcome.err().unwrap().contains("20 轮执行上限"));
    assert_eq!(scenario.executed, MAX_ITERATIONS);
    assert_eq!(scenario.requests, MAX_ITERATIONS);
}

#[tokio::test]
async fn cancellation_stops_before_model_or_tool_execution() {
    let scenario = run(vec![navigation_actions()], true, true).await;
    assert_eq!(scenario.outcome.err().unwrap(), "已取消");
    assert_eq!(scenario.executed, 0);
    assert_eq!(scenario.requests, 0);
}

#[test]
fn download_errors_and_image_receipts_are_distinct() {
    for error in [
        "CODE 403",
        "ERR: 404 Not Found",
        "HTTP/2 429",
        " + FullyQualifiedErrorId : ArgumentOutOfRangeException",
    ] {
        assert!(download_failure(error));
    }
    assert!(!download_failure("CODE 200\n15148"));
    assert!(image_receipt(std::path::Path::new("."), "CODE 200 <html>", "").is_none());
    assert_eq!(recovery_budget("下载一张图", false), 6);
    assert_eq!(recovery_budget("先分析然后实现最后验证", true), 24);
    assert!(image_download("尝试去pixiv下载一张图给我，随便哪个都行"));
}

#[tokio::test]
async fn changed_actions_recover_after_failure_and_finish_past_twenty() {
    let mut rounds = vec![vec![json!({"fixture_tool":"unavailable"})]];
    rounds.extend(
        (0..20).map(|n| vec![json!({"action":"press","key":((b'a'+n%26) as char).to_string()})]),
    );
    let scenario = run(rounds, true, false).await;
    assert!(
        matches!(scenario.outcome, Ok(RunOutcome::Done { .. })),
        "requests {} executed {} error {:?}",
        scenario.requests,
        scenario.executed,
        scenario.outcome.err()
    );
    assert_eq!(scenario.requests, 22);
    assert_eq!(scenario.executed, 20);
}

#[tokio::test]
async fn extension_is_granted_only_once() {
    let rounds = (0..27)
        .map(|n| vec![json!({"action":"press","key":((b'a'+n%26) as char).to_string()})])
        .collect();
    let scenario = run(rounds, true, false).await;
    let error = scenario.outcome.err().unwrap();
    assert!(
        error.contains("26 轮执行上限"),
        "{error}, requests {} executed {}",
        scenario.requests,
        scenario.executed
    );
    assert_eq!(scenario.requests, 26);
}

#[tokio::test]
async fn download_replans_on_http_error_and_requires_decode_receipt() {
    for (last, success) in [("decode", true), ("page", false)] {
        let mut state = AgentState::new("Download fixture".into());
        state.add_user_message("下载一张图".into());
        let rounds = ["probe", last]
            .into_iter()
            .map(|command| vec![json!({"fixture_tool":"bash","fixture_args":{"command":command}})])
            .collect();
        let scenario = run_with_state(rounds, true, false, state).await;
        assert_eq!(scenario.executed, 2);
        assert!(scenario
            .events
            .iter()
            .any(|e| e.verification_success == Some(false)));
        if success {
            assert!(matches!(scenario.outcome, Ok(RunOutcome::Done { .. })));
            assert_eq!(scenario.requests, 3);
        } else {
            assert!(scenario.outcome.err().unwrap().contains("解码尺寸"));
            assert_eq!(scenario.requests, 5);
        }
    }
}
