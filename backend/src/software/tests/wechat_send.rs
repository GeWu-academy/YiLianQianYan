use super::*;
use crate::{
    config::types::{AppConfig, PermissionMode, SandboxConfig},
    safety::{
        execution_gateway::SecurityExecutionOutcome, ApprovalStore, BuiltInRole,
        SecurityExecutionGateway, SecurityExecutionRequest, SecuritySubject,
    },
    tools::{RiskLevel, ToolRegistry},
};
use serde_json::json;

const SEND: &str = "software_wechat_send";

fn linked() -> (Arc<SoftwareRuntime>, Arc<FixtureHost>, Session) {
    let (_, runtime, host, registration) = setup(false);
    let session = attached(&runtime, &host, &registration);
    runtime
        .mutate(|state| {
            state
                .registrations
                .get_mut(&registration.id)
                .unwrap()
                .config
                .adapter = "wechat".into();
            Ok(())
        })
        .unwrap();
    (runtime, host, session)
}

fn request(runtime: Arc<SoftwareRuntime>) -> (SecurityExecutionGateway, SecurityExecutionRequest) {
    let mut tools = ToolRegistry::new();
    tools.register_software(runtime);
    let mut arguments = json!({"recipient":"测试联系人","value":"一条模拟消息"});
    tools
        .get(SEND)
        .unwrap()
        .prepare_call_arguments("chat", &mut arguments)
        .unwrap();
    let mut config = AppConfig::default();
    config.permissions.mode = PermissionMode::FullAccess;
    let gateway = SecurityExecutionGateway::with_sandbox_and_registry(
        SandboxConfig::default(),
        std::env::temp_dir(),
        Arc::new(tools),
    )
    .with_permissions_config(Arc::new(RwLock::new(config)));
    let request = SecurityExecutionRequest {
        tool_name: SEND.into(),
        subject: SecuritySubject::local_user(),
        conversation_id: "chat".into(),
        tool_call_id: "single-call".into(),
        arguments,
    };
    (gateway, request)
}

#[tokio::test]
async fn one_message_needs_explicit_approval_even_in_full_access_and_never_grants_general_control()
{
    let (runtime, host, session) = linked();
    let status = runtime.wechat_status("chat").unwrap();
    assert_eq!(status["observable"], 0);
    assert_eq!(status["connected"], 1);
    assert!(runtime.chat_sessions("chat").unwrap().is_empty());
    let (gateway, mut request) = request(runtime.clone());
    let outcome = gateway
        .execute_with_role(&request, BuiltInRole::Owner, RiskLevel::High)
        .await
        .unwrap();
    let SecurityExecutionOutcome::RequiresApproval { reason, risk_level } = outcome else {
        panic!("expected exact confirmation")
    };
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
    let approvals = ApprovalStore::new();
    let pending = approvals.create(
        "chat".into(),
        "single-call".into(),
        SEND.into(),
        request.arguments.clone(),
        risk_level,
        reason,
        "local_user".into(),
    );
    let allowed = approvals
        .consume_for_approval(&pending.approval_id, "chat")
        .unwrap();
    assert!(approvals
        .consume_for_approval(&pending.approval_id, "chat")
        .is_err());
    request.arguments = allowed.arguments;
    let result = gateway
        .execute_approved_with_role(&request, BuiltInRole::Owner, risk_level)
        .await
        .unwrap();
    let SecurityExecutionOutcome::Executed {
        tool_result,
        verification,
    } = result
    else {
        panic!("not executed")
    };
    assert!(tool_result.ok, "{}", tool_result.content);
    assert!(verification.success, "{}", verification.reason);
    assert!(tool_result.content.starts_with("WECHAT_SEND_VERIFIED\n"));
    let receipt: serde_json::Value = serde_json::from_str(
        tool_result
            .content
            .strip_prefix("WECHAT_SEND_VERIFIED\n")
            .unwrap(),
    )
    .unwrap();
    let updated = runtime
        .sessions()
        .unwrap()
        .into_iter()
        .find(|s| s.id == session.id)
        .unwrap();
    // replace_window invalidates the old observation after a verified action.
    assert_eq!(updated.generation, session.generation + 1);
    assert_eq!(
        receipt["software"]["session"],
        json!({"id": session.id, "generation": updated.generation}),
        "a one-message receipt must not expose the window, executable or other registrations"
    );
    assert_eq!(
        receipt["software"]["operation_id"],
        request.arguments["operation_id"]
    );
    assert_eq!(host.actions.load(Ordering::Acquire), 1);
    assert_eq!(
        runtime
            .history()
            .unwrap()
            .iter()
            .filter(|record| record.action == "wechat_send" && record.state == "verified")
            .count(),
        1
    );
    assert!(runtime.chat_sessions("chat").unwrap().is_empty());
    assert!(runtime
        .ensure_ai_allowed(&updated.target(), "control")
        .is_err());
    assert!(gateway
        .execute_approved_with_role(&request, BuiltInRole::Owner, risk_level)
        .await
        .is_err());
    assert_eq!(host.actions.load(Ordering::Acquire), 1);
}

#[tokio::test]
async fn unchanged_bubble_count_is_unknown_and_blocks_even_a_fresh_operation() {
    let (runtime, host, _) = linked();
    host.unknown.store(true, Ordering::Release);
    let (gateway, request) = request(runtime.clone());
    let result = gateway
        .execute_approved_with_role(&request, BuiltInRole::Owner, RiskLevel::High)
        .await
        .unwrap();
    let SecurityExecutionOutcome::Executed {
        tool_result,
        verification,
    } = result
    else {
        panic!("not executed")
    };
    assert!(!tool_result.ok && tool_result.content.contains("result_unknown"));
    assert!(!verification.success);
    assert!(runtime.wechat_send_target("chat").is_err());
    assert_eq!(host.actions.load(Ordering::Acquire), 1);
    assert_eq!(runtime.sessions().unwrap()[0].state, "result_unknown");
}

#[test]
fn ordinary_control_permission_does_not_approve_a_wechat_send_button() {
    for (label, automation_id) in [("发送（S）", "other"), ("", "send_button"), ("&Send", "")] {
        let (_, runtime, host, registration) = setup(true);
        let session = attached(&runtime, &host, &registration);
        runtime
            .mutate(|state| {
                state
                    .registrations
                    .get_mut(&registration.id)
                    .unwrap()
                    .config
                    .adapter = "wechat".into();
                Ok(())
            })
            .unwrap();
        let mut observed = runtime.observe(session.target()).unwrap();
        observed.controls[0].name = label.into();
        observed.controls[0].automation_id = automation_id.into();
        runtime
            .observations
            .lock()
            .insert(session.id.clone(), observed.clone());
        let err = runtime
            .control(
                session.target(),
                &observed.id,
                &observed.controls[0].id,
                "invoke",
                None,
                &op(),
            )
            .unwrap_err();
        assert_eq!(err.code, "wechat_send_requires_approval");
        assert_eq!(host.actions.load(Ordering::Acquire), 0);
    }
}

#[test]
fn one_message_rejects_extra_fields_changed_registration_and_ambiguous_target() {
    let (runtime, host, session) = linked();
    let mut tools = ToolRegistry::new();
    tools.register_software(runtime.clone());
    let tool = tools.get(SEND).unwrap();
    for mut input in [
        json!({"recipient":"", "value":"test"}),
        json!({"recipient":"甲","value":"a\nb"}),
        json!({"recipient":"甲","value":"test","target":session.target()}),
    ] {
        assert!(tool.prepare_call_arguments("chat", &mut input).is_err());
    }
    let mut input = json!({"recipient":"测试联系人","value":"一条模拟消息"});
    tool.prepare_call_arguments("chat", &mut input).unwrap();
    let valid = tool.security_descriptor(&input).unwrap();
    let mut changed = input.clone();
    changed["value"] = json!("另一条");
    assert_ne!(
        valid.resources,
        tool.security_descriptor(&changed).unwrap().resources
    );
    let mut other = input.clone();
    other["recipient"] = json!("乙");
    assert_ne!(
        valid.resources,
        tool.security_descriptor(&other).unwrap().resources
    );
    let mut retry = input.clone();
    retry["operation_id"] = json!(uuid::Uuid::new_v4().to_string());
    assert_ne!(
        valid.resources,
        tool.security_descriptor(&retry).unwrap().resources
    );
    runtime
        .mutate(|state| {
            state
                .registrations
                .get_mut(&session.registration_id)
                .unwrap()
                .revision += 1;
            let mut second = session.clone();
            second.id = "other".into();
            state.sessions.insert(second.id.clone(), second);
            Ok(())
        })
        .unwrap();
    assert!(tool.security_descriptor(&input).is_err());
    assert!(runtime
        .wechat_send_target("chat")
        .unwrap_err()
        .contains("多个"));
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
}

#[test]
fn current_chat_is_resolved_before_review_and_changed_title_blocks_dispatch() {
    let (runtime, host, session) = linked();
    let mut tools = ToolRegistry::new();
    tools.register_software(runtime.clone());
    let tool = tools.get(SEND).unwrap();
    let mut args = json!({"recipient":"当前会话","value":"一条模拟消息"});
    *host.chat_title.lock() = Some("受控测试群".into());
    assert!(tool.prepare_call_arguments("chat", &mut args).is_err());
    runtime
        .mutate(|state| {
            let app = state
                .registrations
                .get_mut(&session.registration_id)
                .unwrap();
            app.config.allow_observe = true;
            app.config.allow_content = true;
            Ok(())
        })
        .unwrap();
    tool.prepare_call_arguments("chat", &mut args).unwrap();
    assert_eq!(args["recipient"], "受控测试群");
    assert_eq!(args["current_only"], true);
    *host.chat_title.lock() = Some("另一个群".into());
    let e = runtime
        .send_wechat_once(
            "chat",
            session.target(),
            args["registration_revision"].as_u64().unwrap(),
            "受控测试群",
            "一条模拟消息",
            args["operation_id"].as_str().unwrap(),
            true,
        )
        .unwrap_err();
    assert_eq!(e.code, "wechat_target_changed");
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
}
