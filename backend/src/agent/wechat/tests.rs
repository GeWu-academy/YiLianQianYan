use super::*;
use crate::agent::{
    state::AgentState,
    verifier::{DefaultVerifier, Verifier},
};
use crate::integrations::llm::types::ToolCallFunction;
use crate::tools::ToolResult;
use serde_json::json;

fn state(request: &str) -> AgentState {
    let mut state = AgentState::new("test".into());
    state.set_turn_user_start(state.messages.len());
    state.add_user_message(request.into());
    state
}

fn args() -> Value {
    json!({"recipient":"测试联系人","value":"测试文字","operation_id":"op1","target":{"session_id":"s1","generation":3}})
}

fn proof() -> Value {
    json!({"state":"verified","verification_scope":"wechat_outgoing_message","software":{
        "operation_id":"op1","session":{"id":"s1","generation":3},
        "wechat_send":{"recipient":"测试联系人","reused_draft":true,"matched_before":3,"matched_after":4,
            "editor_cleared":true,"outgoing_verified":true,"observed_at":77}}})
}

fn call(state: &mut AgentState, name: &str, content: &str) {
    state.add_assistant_message(
        None,
        Some(vec![ToolCall {
            id: "c1".into(),
            call_type: "function".into(),
            function: ToolCallFunction {
                name: name.into(),
                arguments: args().to_string(),
            },
        }]),
    );
    state.add_tool_result("c1".into(), name.into(), content.into());
}

fn result(state: &AgentState) -> Turn {
    resolve(&state.messages, state.turn_user_start).unwrap()
}

fn ask(state: &mut AgentState, request: &str) {
    state.set_turn_user_start(state.messages.len());
    state.add_user_message(request.into());
}

fn sent() -> String {
    format!("WECHAT_SEND_VERIFIED\n{}", proof())
}

#[test]
fn current_send_is_not_evidenced_by_a_draft_keyboard_or_another_tool() {
    let mut turn = state("用微信给测试联系人发测试文字这条消息");
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    call(&mut turn, DRAFT, "WECHAT_DRAFT_VERIFIED\n{}");
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    let unavailable = result(&turn).reply(|_| false).unwrap();
    assert!(unavailable.contains("草稿") && unavailable.contains("无法确认"));
    assert!(result(&turn).reply(|name| name == SEND).is_none());
    call(&mut turn, "software_control", &sent());
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    call(&mut turn, SEND, &sent());
    let answer = result(&turn).reply(|_| true).unwrap();
    assert!(answer.contains("本机微信已向「测试联系人」发出"));
    assert!(answer.contains("未重复输入") && answer.contains("尚未核实对方是否收到或已读"));
}

#[test]
fn old_draft_is_only_context_and_rejected_send_is_not_replayed() {
    let mut turn = state("在微信输入测试文字，不要发送");
    call(&mut turn, DRAFT, "WECHAT_DRAFT_VERIFIED\n{}");
    turn.add_assistant_message(Some("已发送".into()), None);
    ask(&mut turn, "已经有草稿，不要再次输入，只点击发送");
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    call(
        &mut turn,
        SEND,
        "用户拒绝了工具 software_wechat_send 的执行请求。原始操作未执行。",
    );
    let mut resumed = AgentState::new("test".into());
    resumed.load_history(turn.messages);
    resumed.set_turn_user_start(turn.turn_user_start.unwrap());
    let answer = result(&resumed).reply(|_| true).unwrap();
    assert!(answer.contains("拒绝") && answer.contains("没有执行"));
}

#[test]
fn skipped_sibling_written_before_approval_cannot_hide_the_actual_result() {
    let mut turn = state("用微信发送测试文字给测试联系人");
    call(&mut turn, SEND, &sent());
    let original = turn.messages.pop().unwrap();
    let calls = turn
        .messages
        .last_mut()
        .unwrap()
        .tool_calls
        .as_mut()
        .unwrap();
    let mut skipped = calls[0].clone();
    skipped.id = "c2".into();
    calls.push(skipped);
    turn.add_tool_result(
        "c2".into(),
        SEND.into(),
        "工具 software_wechat_send 的调用因等待审批被跳过，未执行。".into(),
    );
    turn.messages.push(original);
    crate::agent::state::tool_protocol::validate(&turn.messages).unwrap();
    assert!(result(&turn)
        .reply(|_| true)
        .unwrap()
        .contains("本机微信已向"));
}

#[test]
fn follow_up_reports_a_previous_draft_without_inventing_a_send() {
    let mut turn = state("在微信当前群里输入测试文字，先别发");
    call(&mut turn, DRAFT, "WECHAT_DRAFT_VERIFIED\n{}");
    turn.add_assistant_message(Some("消息已发送给对方".into()), None);
    ask(&mut turn, "你真的发出去了吗？");
    let answer = result(&turn).reply(|_| true).unwrap();
    assert!(answer.contains("上次") && answer.contains("草稿") && answer.contains("没有发送回执"));
    ask(&mut turn, "你确定吗？");
    assert!(result(&turn).reply(|_| true).unwrap().contains("草稿"));
    ask(&mut turn, "如何判断微信发送成功？");
    assert!(resolve(&turn.messages, turn.turn_user_start).is_none());
    ask(&mut turn, "微信支持发送图片吗？");
    assert!(resolve(&turn.messages, turn.turn_user_start).is_none());
}

#[test]
fn observation_or_a_quoted_marker_never_certifies_delivery() {
    let mut turn = state("你是否可以监管我的微信");
    assert!(resolve(&turn.messages, turn.turn_user_start).is_none());
    call(&mut turn, "software_observe", &sent());
    assert!(resolve(&turn.messages, turn.turn_user_start).is_none());
    ask(&mut turn, "用微信给测试联系人发送测试文字");
    turn.add_assistant_message(Some(sent()), None);
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    call(&mut turn, SEND, &sent());
    turn.messages.last_mut().unwrap().tool_call_id = Some("not-the-call".into());
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
}

#[test]
fn failed_unknown_or_incomplete_send_is_terminal() {
    for body in [
        "工具结果验证失败。\nWECHAT_SEND_VERIFIED\n{}",
        "result_unknown: timeout",
        "WECHAT_SEND_VERIFIED\n{}",
        "WECHAT_DRAFT_VERIFIED\n{}",
    ] {
        let mut turn = state("微信发送测试文字给测试联系人");
        call(&mut turn, SEND, body);
        assert_eq!(
            result(&turn).check(),
            CompletionCheck::MissingWechatSendEvidence
        );
        let answer = result(&turn).reply(|_| true).unwrap();
        assert!(
            !answer.contains("已发送") && !answer.contains("已向"),
            "{body}"
        );
    }
}

#[test]
fn a_verified_old_send_cannot_confirm_a_new_one() {
    let mut turn = state("微信发送测试文字给测试联系人");
    call(&mut turn, SEND, &sent());
    ask(&mut turn, "对方已读了吗？");
    assert!(result(&turn).reply(|_| true).unwrap().contains("无法确认"));
    ask(&mut turn, "用微信发送另一条消息给测试联系人");
    assert_eq!(
        result(&turn).check(),
        CompletionCheck::MissingWechatSendEvidence
    );
    assert!(result(&turn).reply(|_| true).is_none());
}

#[test]
fn draft_receipt_confirms_only_the_composer() {
    let mut turn = state("在微信当前群聊输入测试文字，先别发送");
    call(&mut turn, DRAFT, "WECHAT_DRAFT_VERIFIED\n{}");
    let text = result(&turn).reply(|_| true).unwrap();
    assert!(text.contains("草稿") && text.contains("未发送"));
    assert!(!text.contains("已发送"));
}

#[test]
fn rotated_view_requires_scoped_append_evidence() {
    let mut data = proof();
    data["software"]["wechat_send"]["matched_after"] = json!(1);
    assert!(verified_send(&data, &args()).is_none());
    for evidence in ["tail_overlap", "fresh_time_marker"] {
        data["software"]["wechat_send"]["append_evidence"] = json!(evidence);
        assert!(verified_send(&data, &args()).is_some());
        let mut other = args();
        other["operation_id"] = json!("wrong");
        assert!(verified_send(&data, &other).is_none());
    }
    data["software"]["wechat_send"]["matched_after"] = json!(0);
    assert!(verified_send(&data, &args()).is_none());
}

#[test]
fn wrapped_failure_reports_the_stopped_step_and_never_repeats() {
    for (code, cue) in [
        ("wechat_focus_changed", "前台"),
        ("wechat_input_changed", "鼠标"),
        ("wechat_recipient_unverified", "备注名"),
        ("result_unknown", "不会自动重试"),
    ] {
        let mut turn = state("用微信给测试联系人发送测试文字");
        call(
            &mut turn,
            SEND,
            &format!("工具结果验证失败。\n工具反馈：{code}: failure"),
        );
        assert!(result(&turn).reply(|_| true).unwrap().contains(cue));
    }
}

#[tokio::test]
async fn send_requires_the_right_verified_interaction() {
    let verifier = DefaultVerifier::new(".");
    let valid = ToolResult::success_with_structured("verified", Some(proof()));
    assert!(verifier.verify(SEND, &args(), &valid).await.success);
    assert!(!verifier.verify(SEND, &json!({}), &valid).await.success);
    assert!(
        verifier
            .verify(
                SEND,
                &json!({"recipient":"测试联系人","value":"测试文字"}),
                &valid
            )
            .await
            .success
    );
    for (pointer, value) in [
        ("/verification_scope", json!("software_window_interaction")),
        ("/software/operation_id", json!("other")),
        ("/software/session/id", json!("another")),
        ("/software/wechat_send/recipient", json!("其他联系人")),
        ("/software/wechat_send/matched_after", json!(3)),
        ("/software/wechat_send/observed_at", json!(0)),
        ("/software/wechat_send/editor_cleared", json!(false)),
        ("/software/wechat_send/outgoing_verified", json!(false)),
    ] {
        let mut bad = proof();
        *bad.pointer_mut(pointer).unwrap() = value;
        let output = ToolResult::success_with_structured("verified", Some(bad));
        assert!(
            !verifier.verify(SEND, &args(), &output).await.success,
            "{pointer}"
        );
    }
}
