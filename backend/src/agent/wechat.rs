//! WeChat actions have two distinct outcomes. Only the native caller can
//! attest to an outgoing message. Keep that distinction across approval resume.
use super::completion_guard::CompletionCheck;
use crate::integrations::llm::types::{ChatMessage, ToolCall};
use crate::interaction::chat_understanding::{requests_wechat_draft, requests_wechat_send};
use crate::software::WechatSendReceipt;
use serde_json::Value;

pub(super) const SEND: &str = "software_wechat_send";
pub(super) const DRAFT: &str = "software_wechat_draft";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Action {
    Draft,
    Send,
}

impl Action {
    pub(super) fn tool(self) -> &'static str {
        match self {
            Self::Send => SEND,
            Self::Draft => DRAFT,
        }
    }

    fn missing(self) -> CompletionCheck {
        match self {
            Self::Send => CompletionCheck::MissingWechatSendEvidence,
            Self::Draft => CompletionCheck::MissingWechatDraftEvidence,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Turn {
    Pending {
        action: Action,
        draft_verified: bool,
    },
    Confirmed(String),
    Unconfirmed(Action, String),
}

impl Turn {
    pub(super) fn check(&self) -> CompletionCheck {
        match self {
            Self::Pending { action, .. } | Self::Unconfirmed(action, _) => action.missing(),
            Self::Confirmed(_) => CompletionCheck::Ready,
        }
    }

    pub(super) fn reply(self, can_call: impl FnOnce(&str) -> bool) -> Option<String> {
        match self {
            Self::Confirmed(text) | Self::Unconfirmed(_, text) => Some(text),
            Self::Pending { action, .. } if can_call(action.tool()) => None,
            Self::Pending {
                action: Action::Send,
                draft_verified: true,
            } => Some("只核实了微信草稿，尚无本机发送回执，无法确认消息已发出。".into()),
            Self::Pending {
                action: Action::Send,
                draft_verified: false,
            } => Some("没有取得微信发送回执，无法确认消息已发出。".into()),
            Self::Pending {
                action: Action::Draft,
                ..
            } => Some("没有取得微信输入框的回读结果，无法确认草稿已填写。".into()),
        }
    }
}

/// Both the live verifier and a resumed turn require the same scoped evidence.
/// An editor becoming empty is insufficient without a new outgoing row.
pub(super) fn verified_send(proof: &Value, args: &Value) -> Option<WechatSendReceipt> {
    let software = &proof["software"];
    let send: WechatSendReceipt = serde_json::from_value(software["wechat_send"].clone()).ok()?;
    let recipient = send.recipient.trim();
    let operation = software["operation_id"].as_str()?;
    if !args.is_object()
        || proof["state"] != "verified"
        || proof["verification_scope"] != "wechat_outgoing_message"
        || !send.confirms_local_send(recipient)
        || operation.trim().is_empty()
        || args["recipient"].as_str()?.trim() != recipient
        || args["operation_id"]
            .as_str()
            .is_some_and(|id| id != operation)
        || args["target"]["session_id"]
            .as_str()
            .is_some_and(|id| software["session"]["id"] != id)
    {
        return None;
    }
    Some(send)
}

#[derive(Debug)]
enum Receipt {
    Draft,
    LocalSend(WechatSendReceipt),
    Failed(Action, String),
}

fn send_stop_reason(body: &str) -> Option<&'static str> {
    // Approval resumption wraps the original tool error in a verification report.
    let feedback = body
        .lines()
        .find_map(|line| line.strip_prefix("工具反馈："))
        .unwrap_or(body);
    let (code, _) = feedback.trim_start().split_once(':')?;
    Some(match code {
        "wechat_focus_changed" => {
            "微信未能保持在前台，未点击发送。请关闭遮挡的弹窗，确认草稿后再操作。"
        }
        "wechat_window_hidden" | "window_closed" => {
            "微信主窗口未能恢复，未点击发送。请打开微信主窗口并检查软件挂载。"
        }
        "wechat_input_changed" => "鼠标或按键仍在使用，未点击发送。请核对微信输入框中保留的草稿。",
        "wechat_send_obscured" => "微信发送按钮被遮挡，未点击发送。请移开遮挡窗口并检查草稿。",
        "wechat_draft_conflict" | "wechat_draft_changed" => {
            "输入框已有不同内容，未点击发送。请先核对微信里的草稿。"
        }
        "wechat_selection_failed"
        | "wechat_recipient_unverified"
        | "wechat_recipient_not_found" => {
            "未能确认微信单聊，未点击发送。请打开目标聊天并核对完整备注名。"
        }
        "wechat_ambiguous_recipient" => "有多个同名微信会话，未发送。请先使用唯一备注。",
        "wechat_group_unsupported" => "仅支持微信单聊，本次没有发送群消息。",
        "wechat_target_changed" | "wechat_scope_changed" => {
            "微信窗口或目标会话已改变，未点击发送。请核对原会话。"
        }
        "wechat_send_unavailable" | "wechat_control_unavailable" => {
            "无法定位可用的微信控件，未点击发送。请核对原聊天和草稿。"
        }
        _ => return None,
    })
}

fn failure(action: Action, body: &str) -> Receipt {
    let reason = if body.starts_with("用户拒绝") {
        "你已拒绝这次审批，操作没有执行。"
    } else if body.contains("result_unknown") || body.contains("结果不确定") {
        "微信操作结果不确定，不会自动重试。请先在原聊天核对最新消息，再到「软件挂载」核对未知结果。"
    } else if let Some(reason) = (action == Action::Send)
        .then(|| send_stop_reason(body))
        .flatten()
    {
        reason
    } else if body.contains("许可")
        || body.contains("权限")
        || body.contains("授权")
        || body.contains("连接")
    {
        "微信连接或许可未就绪。请在「软件挂载」中检查微信窗口和操作许可。"
    } else if action == Action::Send {
        "没有取得可核实的微信发送回执。请先检查当前聊天记录，避免重复发送。"
    } else {
        "未能核实微信草稿，请先检查当前聊天和输入框。"
    };
    Receipt::Failed(action, reason.into())
}

// Approval pauses the first action, so a skipped sibling can be recorded before
// the approved result. Read the calls in request order, matching their own batch.
fn paired_results(messages: &[ChatMessage]) -> impl Iterator<Item = (&ToolCall, &str)> {
    messages
        .iter()
        .enumerate()
        .filter(|(_, turn)| turn.role == "assistant")
        .flat_map(move |(index, turn)| {
            turn.tool_calls
                .as_deref()
                .unwrap_or_default()
                .iter()
                .filter_map(move |call| {
                    let name = call.function.name.as_str();
                    if call.id.is_empty() || !matches!(name, SEND | DRAFT) {
                        return None;
                    }
                    let result = messages[index + 1..]
                        .iter()
                        .take_while(|row| row.role == "tool")
                        .find(|row| {
                            row.tool_call_id.as_deref() == Some(call.id.as_str())
                                && row.name.as_deref() == Some(name)
                        })?;
                    Some((call, result.content.as_deref().unwrap_or_default()))
                })
        })
}

fn receipt(messages: &[ChatMessage]) -> Option<Receipt> {
    let mut draft = None;
    for (call, body) in paired_results(messages) {
        let name = call.function.name.as_str();
        // A co-issued ask_user parks the actual action until the answer arrives.
        if body.starts_with('{')
            && serde_json::from_str::<Value>(body).is_ok_and(|v| {
                v["status"] == "not_executed" && v["reason"] == "waiting_for_user_input"
            })
        {
            continue;
        }
        if name == SEND {
            let sent = body
                .strip_prefix("WECHAT_SEND_VERIFIED\n")
                .and_then(|json| serde_json::from_str::<Value>(json).ok())
                .and_then(|proof| {
                    let args = serde_json::from_str::<Value>(&call.function.arguments).ok()?;
                    verified_send(&proof, &args).map(Receipt::LocalSend)
                });
            return Some(sent.unwrap_or_else(|| failure(Action::Send, body)));
        }
        draft = Some(if body.lines().next() == Some("WECHAT_DRAFT_VERIFIED") {
            Receipt::Draft
        } else {
            failure(Action::Draft, body)
        });
    }
    draft
}

fn requested(text: &str, previous: Option<&str>) -> Option<Action> {
    if requests_wechat_send(text, previous) {
        Some(Action::Send)
    } else if requests_wechat_draft(text, previous) {
        Some(Action::Draft)
    } else {
        None
    }
}

fn status_question(text: &str) -> bool {
    let punctuation = text.trim_end().ends_with(['？', '?']);
    let text = text.trim().trim_end_matches(['？', '?', '。', '！', '!']);
    if [
        "如何",
        "怎么判断",
        "怎么操作",
        "为什么会",
        "示例",
        "举例",
        "解释",
        "讨论",
        "测试用例",
        "代码",
        "支持",
        "能否",
        "能不能",
        "怎么发",
        "教程",
    ]
    .iter()
    .any(|word| text.contains(word))
    {
        return false;
    }
    matches!(
        text,
        "真的" | "真的吗" | "确定吗" | "你确定吗" | "成功了吗" | "完成了吗"
    ) || [
        "发了",
        "发出",
        "已发",
        "发送了",
        "发送成功",
        "发成功",
        "发完",
        "有没有发",
        "没发",
        "发没发",
        "发给了",
        "发给谁",
        "发过",
        "送达",
        "对方收到",
        "他收到",
        "她收到",
        "回执",
        "已读",
    ]
    .iter()
    .any(|term| text.contains(term))
        && (punctuation
            || ["吗", "没", "没有", "呢", "了吗", "没收到"]
                .iter()
                .any(|term| text.ends_with(term))
            || [
                "有没有",
                "是否已",
                "到底发",
                "为什么没",
                "怎么没",
                "发没发",
                "发给谁",
            ]
            .iter()
            .any(|term| text.contains(term)))
}

// Only walk through consecutive status questions. An unrelated request ends
// the reference chain, and a prior result is never proof for a fresh action.
fn previous_status(messages: &[ChatMessage], mut end: usize, question: &str) -> Option<Turn> {
    if !status_question(question) {
        return None;
    }
    while let Some(index) = messages[..end].iter().rposition(|m| m.role == "user") {
        match receipt(&messages[index+1..end]){
            Some(Receipt::Draft)=>return Some(Turn::Confirmed(
                "上次只核实了微信草稿，没有发送回执。这一轮没有发送消息。".into())),
            Some(Receipt::LocalSend(sent))=>return Some(Turn::Confirmed(format!(
                "上次的回执只证明本机微信向「{}」发出了消息，无法确认对方是否收到或已读。这一轮没有再次发送。",sent.recipient))),
            Some(Receipt::Failed(_,reason))=>return Some(Turn::Confirmed(format!(
                "上次没有取得成功回执。{reason}这一轮没有再次执行。"))),
            None=>{}
        }
        let text = messages[index].content.as_deref()?;
        if requested(text, None).is_some() {
            return Some(Turn::Confirmed(
                "上一次没有能核实的微信发送回执。这一轮没有发送消息。".into(),
            ));
        }
        if !status_question(text) {
            break;
        }
        end = index;
    }
    (question.contains("微信") && question.contains('发'))
        .then(|| Turn::Confirmed("当前对话没有可核实的微信发送回执，无法确认是否发出。".into()))
}

pub(super) fn resolve(messages: &[ChatMessage], start: Option<usize>) -> Option<Turn> {
    let start = start.or_else(|| messages.iter().rposition(|m| m.role == "user"))?;
    let current = messages.get(start..)?;
    let prior = messages[..start].iter().rposition(|m| m.role == "user");
    let mut previous = prior.and_then(|i| messages[i].content.as_deref());
    let mut goal = None;
    let mut after = 0;
    for (i, user) in current.iter().enumerate().filter(|(_, m)| m.role == "user") {
        let text = user.content.as_deref().unwrap_or_default().trim();
        if let Some(action) = requested(text, previous) {
            goal = Some(action);
            after = i + 1;
        } else if i > 0
            && (crate::interaction::chat_understanding::explicit_read_only(text)
                || super::completion_guard::cancels_text_input(text))
        {
            goal = None;
        }
        previous = Some(text);
    }
    match receipt(&current[after..]) {
        Some(Receipt::LocalSend(sent)) => {
            let note = if sent.reused_draft {
                "沿用了原草稿，未重复输入。"
            } else {
                ""
            };
            return Some(Turn::Confirmed(format!(
                "本机微信已向「{}」发出消息。{note}尚未核实对方是否收到或已读。",
                sent.recipient
            )));
        }
        Some(Receipt::Failed(action, reason)) => return Some(Turn::Unconfirmed(action, reason)),
        Some(Receipt::Draft) if goal == Some(Action::Send) => {
            return Some(Turn::Pending {
                action: Action::Send,
                draft_verified: true,
            })
        }
        Some(Receipt::Draft) => {
            return Some(Turn::Confirmed("已写入并核对微信草稿，未发送。".into()))
        }
        None => {}
    }
    if let Some(answer) = previous.and_then(|text| previous_status(messages, start, text)) {
        return Some(answer);
    }
    goal.map(|action| Turn::Pending {
        action,
        draft_verified: false,
    })
}

#[cfg(test)]
mod tests;
