use super::{runtime::ChatRuntime, ChatApiError};
use crate::{
    agent::engine::AgentEvent,
    db::conversation_modes::WorkspaceMode,
    execution::context_manifest::ContextStatus,
    integrations::llm::client::LlmClient,
    interaction::chat_understanding::{self, Action, Domain, Exchange, Scope, Understanding},
};
use std::{sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

const ROUTE_KIND: &str = "interaction_route";
pub(super) const DIRECT_REPLY: &str = "reply/v1";

pub(super) async fn refine(
    understanding: &mut Understanding,
    mode: WorkspaceMode,
    client: &LlmClient,
    runtime: &ChatRuntime,
    text: &str,
    cancel: &CancellationToken,
) -> Result<(), ChatApiError> {
    if mode != WorkspaceMode::Auto
        || runtime.model_pool_id.is_some()
        || !understanding.semantic_candidate(text)
        || route_entry(&runtime.context_manifest)
            .is_some_and(|entry| entry.version.as_deref() == Some(DIRECT_REPLY))
        || crate::safety::contains_sensitive_content(text)
    {
        return Ok(());
    }
    let messages = chat_understanding::semantic_messages(text);
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(super::preparation_cancelled()),
        result = tokio::time::timeout(Duration::from_secs(3), client.invoke_with_max_tokens(&messages, &[], 250)) => result,
    };
    let labels = result.ok().and_then(Result::ok).and_then(|reply| {
        let body = reply.choices.first()?.message.content.as_deref()?.trim();
        let body = body
            .strip_prefix("```json")
            .and_then(|body| body.strip_suffix("```"))
            .unwrap_or(body);
        serde_json::from_str(body).ok()
    });
    if let Some(labels) = labels {
        understanding.apply_semantic(labels);
    } else {
        understanding.reasons.push("semantic_unavailable");
    }
    Ok(())
}

fn apply_scope(runtime: &mut ChatRuntime, scope: Scope, version: Option<&str>) {
    runtime.tools = Arc::new(runtime.tools.filtered(|name| {
        if version == Some(DIRECT_REPLY) {
            return false;
        }
        if matches!(name, "save_memory" | "update_memory") {
            return matches!(version, Some("memory" | "memory/v2"));
        }
        match scope {
            Scope::WechatSend => matches!(
                name,
                "software_wechat_send" | "ask_user" | "software_sessions"
            ),
            Scope::Conversation => name == "ask_user",
            Scope::Read => chat_understanding::allows_read_tool(name),
            Scope::WechatDraft => {
                matches!(name, "software_wechat_draft" | "ask_user")
                    // Earlier turns may already have a pending session lookup approval.
                    || name == "software_sessions" && matches!(version, Some("standard" | "memory"))
            }
            Scope::SoftwareRead | Scope::SoftwareControl => {
                matches!(name, "ask_user" | "software_sessions" | "software_observe")
                    || scope == Scope::SoftwareControl && name == "software_control"
            }
            Scope::Work => name != "software_wechat_send",
        }
    }));
    if matches!(
        scope,
        Scope::SoftwareRead | Scope::SoftwareControl | Scope::WechatDraft | Scope::WechatSend
    ) {
        let mut names: Vec<_> = runtime
            .tools
            .all()
            .into_iter()
            .map(|tool| tool.name())
            .collect();
        names.sort_unstable();
        if names.is_empty() {
            runtime.prompt.push_str("\n本轮没有可用工具");
        } else {
            runtime.prompt.push_str("\n本轮仅可调用 ");
            runtime.prompt.push_str(&names.join("、"));
        }
        runtime
            .prompt
            .push_str("。缺少所需工具时说明本轮能力限制，不推断软件未连接。");
        if names.contains(&"software_observe") {
            runtime
                .prompt
                .push_str("查找指定控件时可用 software_observe 的 query 按名称或自动化标识搜索。");
        }
    }
}

fn guidance(understanding: &Understanding) -> &'static str {
    if understanding.scope == Scope::WechatSend {
        return "本轮要发送一条微信消息。不要使用不存在的 software_act，不能通过通用控件代发。用户明确指定当前聊天或答复「就是当前会话」时，recipient 必须填「当前会话」，由程序核实实际对话名称。正文沿用紧邻上一条发送指令中「发一句」之后的原文，不能把确认语作为正文。群聊仅支持已打开的当前会话。收件人和完整正文必须由用户明确指定；缺少或有歧义时先 ask_user 确认，绝不猜测或把指令当正文。仅调用一次 software_wechat_send，recipient 为聊天对象，value 保留用户原文。待用户逐条核准。只有 WECHAT_SEND_VERIFIED 表示本机已发出，不能推断对方收到或已读。草稿、按键、点击和程序启动都不是发送证据。失败、取消或未确认均不自动重试。";
    }
    if understanding.reasons.contains(&"wechat_status") {
        return "先用 software_sessions 实查微信连接和监管状态。查看 wechat 字段，授权列表为空不等于软件未连接。分别说明连接、观察、操作和后台监管；不读取聊天正文，不自行更改权限。";
    }
    if matches!(
        understanding.scope,
        Scope::SoftwareRead | Scope::SoftwareControl
    ) {
        return "用户点名软件时，第一步直接用 software_observe，app 填用户说的软件名。仅指当前窗口时可省略 app。工具返回找不到目标或目标不唯一时，才用 software_sessions。列表中的窗口均可观察控件，allow_content 只决定正文。用户要读当前微信会话时用 software_observe 的 read_chat=true，允许微信保持最小化。按可见文字、控件层级和状态理解界面。如果用户要读画面但结构化控件未提供所需文字，且允许窗口文字识别，用 software_observe 的 read_pixels=true 读取该窗口。要求只看时直接据实回答；要求操作时，从最新观察选 element_id 和 observation_id 调用 software_control。不要让用户提供句柄或控件编号。只执行请求的操作，保留草稿、禁止保存或发送等限制。切换界面后重新观察，只有核对到目标状态才报告完成。";
    }
    if understanding.scope == Scope::WechatDraft {
        return "直接调用 software_wechat_draft，省略 target，由本机选择已连接且已获许可的微信窗口。群名与内容取自用户请求，接续修改时沿用明确的群名。要求补成、改成或指定最终草稿用 replace=true；要求追加用 false。只有工具回读成功才能报告已填写。窗口或许可不足时简短转述工具给出的下一步。";
    }
    if understanding.uncertain_reference && understanding.scope == Scope::Conversation {
        return "如果无法从已有上下文唯一确定用户指的对象，向用户简短核实对象。";
    }
    if understanding.exchange == Exchange::Mixed {
        return "先自然回应用户的感受或近况，再回应实际请求。以当前允许的操作范围为准。";
    }
    if understanding.domains.contains(&Domain::Research)
        || understanding.domains.contains(&Domain::Web)
    {
        return "研究时说明依据和来源状态，区分已核实的事实与推断。";
    }
    if understanding.domains.contains(&Domain::Development)
        && understanding.actions.contains(&Action::Execute)
    {
        return "先了解实际工程和约束，完成操作后用真实结果验证。";
    }
    if understanding.scope == Scope::Conversation {
        return "按当前角色和用户要求直接作答；续写、翻译或改写时沿用本对话上一轮的内容。";
    }
    "回答当前请求，说明真正完成的结果和仍需确认的事项。"
}

/// Use the ordinary answer path for a specified text deliverable. A pending action,
/// an unresolved reference or an explicit request for an input control keeps its tools.
fn direct_answer(
    runtime: &ChatRuntime,
    route: &Understanding,
    text: &str,
    previous: Option<&str>,
    resources: &[String],
) -> bool {
    if route.memory_change
        || route.uncertain_reference
        || route.actions.contains(&Action::Execute)
        || route
            .domains
            .iter()
            .any(|domain| matches!(domain, Domain::Image | Domain::Web | Domain::Voice))
        || !matches!(route.scope, Scope::Conversation | Scope::Read)
    {
        return false;
    }
    let interactive = |message: &str| {
        let message = message.to_ascii_lowercase();
        [
            "表单",
            "问卷",
            "卡片",
            "按钮",
            "可交互",
            "交互式",
            "图表",
            "散点图",
            "柱状图",
            "折线图",
            "网页",
            "页面",
            "暂停",
            "等我确认",
            "先问我",
            "ask_user",
            "html",
            "chart",
            "form",
        ]
        .iter()
        .any(|term| message.contains(term))
    };
    if interactive(text)
        || previous.is_some_and(interactive)
            && (route.actions.contains(&Action::Continue)
                || route.actions.contains(&Action::Correct))
    {
        return false;
    }
    let roleplay = matches!(
        runtime.agent_id.as_deref(),
        Some(
            "interaction-storyteller" | "interaction-language-partner" | "interaction-museum-guide"
        )
    );
    if !resources.is_empty() {
        // The current upload already supplied its complete text. Images, truncated
        // previews and requests for additional sources still need the read tools.
        return route.reasons.contains(&"provided_attachment")
            && resources.iter().all(|id| {
                runtime.context_manifest.entries.iter().any(|entry| {
                    entry.kind == "resource"
                        && entry.source_id == *id
                        && entry.status == ContextStatus::Resolved
                        && entry.chars > 0
                })
            });
    }
    if roleplay {
        return true;
    }
    if route.scope == Scope::Read {
        return false;
    }
    route.actions.contains(&Action::Share)
        || [
            "只答",
            "只输出",
            "只回复",
            "仅回答",
            "直接回答",
            "翻译",
            "译成",
            "改写",
            "换个说法",
            "短一点",
        ]
        .iter()
        .any(|term| text.contains(term))
}

pub(super) fn apply(
    runtime: &mut ChatRuntime,
    understanding: &Understanding,
    text: &str,
    previous: Option<&str>,
    resources: &[String],
) {
    let direct = direct_answer(runtime, understanding, text, previous, resources);
    if !direct {
        runtime.prompt.push_str(crate::api::rich_content::PROMPT);
    }

    let version = if direct {
        DIRECT_REPLY
    } else {
        match (
            understanding.scope == Scope::WechatDraft,
            understanding.memory_change,
        ) {
            (true, true) => "memory/v2",
            (true, false) => "standard/v2",
            (false, true) => "memory",
            (false, false) => "standard",
        }
    };
    apply_scope(runtime, understanding.scope, Some(version));
    let scope = match understanding.scope {
        Scope::Conversation => "conversation",
        Scope::Read => "read",
        Scope::WechatDraft => "wechat_draft",
        Scope::WechatSend => "wechat_send",
        Scope::SoftwareRead => "software_read",
        Scope::SoftwareControl => "software_control",
        Scope::Work => "work",
    };
    let prompt = if direct {
        "按照用户指定的语言和格式直接给出答案。静态表格用 Markdown 管道表格，包含表头和分隔行。续写或改写时承接前文。"
    } else {
        guidance(understanding)
    };
    runtime.prompt.push_str("\n\n");
    runtime.prompt.push_str(prompt);
    runtime.context_manifest.record(
        ROUTE_KIND,
        scope,
        Some(version.into()),
        ContextStatus::Resolved,
        0,
        Some(prompt),
    );
    runtime.context_manifest.record(
        "interaction_basis",
        scope,
        None,
        ContextStatus::Resolved,
        0,
        Some(&understanding.reasons.join(", ")),
    );
    if let Some(agent) = &runtime.agent_id {
        runtime.context_manifest.record(
            "interaction_agent",
            agent,
            None,
            ContextStatus::Resolved,
            0,
            None,
        );
    }
}

pub(super) fn restored_scope(
    entry: &crate::execution::context_manifest::ContextEntry,
) -> Result<Scope, String> {
    Ok(match entry.source_id.as_str() {
        "conversation" => Scope::Conversation,
        "read" => Scope::Read,
        "wechat_draft" => Scope::WechatDraft,
        "wechat_send" => Scope::WechatSend,
        "software_read" => Scope::SoftwareRead,
        "software_control" => Scope::SoftwareControl,
        "work" => Scope::Work,
        _ => return Err("无法恢复此轮的交互范围".into()),
    })
}

pub(super) fn restore(
    runtime: &mut ChatRuntime,
    entry: &crate::execution::context_manifest::ContextEntry,
) -> Result<(), String> {
    let scope = restored_scope(entry)?;
    apply_scope(runtime, scope, entry.version.as_deref());
    if let Some(reason) = &entry.reason {
        runtime.prompt.push_str("\n\n");
        runtime.prompt.push_str(reason);
    }
    runtime.context_manifest.entries.push(entry.clone());
    Ok(())
}

pub(super) fn route_entry(
    manifest: &crate::execution::context_manifest::ContextManifest,
) -> Option<&crate::execution::context_manifest::ContextEntry> {
    manifest
        .entries
        .iter()
        .find(|entry| entry.kind == ROUTE_KIND)
}

pub(super) fn event(id: &str, understanding: &Understanding, agent_id: Option<&str>) -> AgentEvent {
    let mut event = AgentEvent::error_event(id, String::new());
    event.event_type = "interaction_route".into();
    event.error = None;
    let mut details = serde_json::json!(understanding);
    details["agent_id"] = serde_json::json!(agent_id);
    event.args = Some(details);
    event
}
