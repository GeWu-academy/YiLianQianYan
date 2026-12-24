//! A text answer cannot substitute for an action on the current turn.
use super::*;

/// A combined turn needs all requested outcomes. Alternatives within one group
/// are interchangeable, but a source never proves delivery of a destination.
pub(super) struct Missing {
    pub group: usize,
    pub image: Option<String>,
    pub name: &'static str,
    pub source: bool,
    pub blocked: bool,
}

pub(super) fn source(name: &str) -> bool {
    matches!(
        name,
        "read_file"
            | "glob"
            | "grep"
            | "web_fetch"
            | "ai_search"
            | "vision_analysis"
            | "software_observe"
            | "software_sessions"
            | "screenshot"
    )
}

pub(super) fn interrupted(text: &str) -> bool {
    text.contains(['?', '？'])
        || [
            "请确认",
            "请提供",
            "请补充",
            "请告诉我",
            "需要确认",
            "需要补充",
            "需要授权",
            "需要你",
            "权限不足",
            "未授权",
            "拒绝",
            "已取消",
            "不再执行",
            "停止执行",
            "不保存",
            "不要保存",
            "无需保存",
            "看不清",
            "无法辨认",
            "未能识别",
            "需要登录",
            "余额不足",
        ]
        .iter()
        .any(|s| text.contains(s))
}

pub(super) fn declined(state: &AgentState) -> bool {
    let Some(turn) = state.turn_user_start.and_then(|i| state.messages.get(i..)) else {
        return false;
    };
    crate::api::chat::question_workflow::latest_answer(turn).is_some_and(|answer| {
        let answer = answer
            .trim()
            .trim_end_matches(['。', '！', '!'])
            .to_ascii_lowercase();
        matches!(
            answer.as_str(),
            "不" | "算了" | "no" | "cancel" | "stop" | "否" | "停止" | "放弃" | "不用了"
        ) || [
            "取消",
            "不保存",
            "不需要",
            "不执行",
            "不要",
            "拒绝",
            "别保存",
            "不用保存",
            "不记",
            "不添加",
            "不创建",
        ]
        .iter()
        .any(|word| answer.starts_with(word))
    })
}

impl Missing {
    pub fn hint(&self) -> String {
        let image = self
            .image
            .as_ref()
            .map(|id| format!("，resource_id={}", serde_json::json!(id)))
            .unwrap_or_default();
        format!("本轮尚缺 {} 的有效回执{image}。先核对当前用户请求和已取得的证据，只补未完成的步骤。不要重复已完成的操作。缺少必要信息时用 ask_user，用户拒绝、取消或权限不足时停止，不得声称完成。",self.name)
    }
}

pub(super) enum Evidence {
    Absent,
    Verified,
    Blocked,
}

#[path = "turn_evidence/receipts.rs"]
mod receipts;
pub(super) use receipts::{has_failed_vision, receipt};

fn evidence(turn: &[ChatMessage], alternatives: &[&str], image: Option<&str>) -> Evidence {
    let mut status = Evidence::Absent;
    for (i, m) in turn
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == "assistant")
    {
        for call in m.tool_calls.iter().flatten() {
            let name = call.function.name.as_str();
            if !alternatives.contains(&name) {
                continue;
            }
            if let Some(id) = image {
                if name != "vision_analysis"
                    || !serde_json::from_str::<serde_json::Value>(&call.function.arguments)
                        .is_ok_and(|v| v["resource_id"] == id)
                {
                    continue;
                }
            }
            let paired = turn[i + 1..]
                .iter()
                .take_while(|m| m.role == "tool")
                .find(|m| {
                    m.tool_call_id.as_deref() == Some(call.id.as_str())
                        && m.name.as_deref() == Some(name)
                });
            match paired
                .and_then(|m| m.content.as_deref())
                .map(|s| receipt(name, s))
                .unwrap_or(Evidence::Blocked)
            {
                Evidence::Verified => return Evidence::Verified,
                Evidence::Blocked => status = Evidence::Blocked,
                Evidence::Absent => {}
            }
        }
    }
    status
}

pub(super) fn missing(state: &AgentState, registry: &ToolRegistry) -> Option<Missing> {
    if registry.requirements.is_empty() {
        return None;
    }
    let turn = state.messages.get(state.turn_user_start?..)?;
    if turn.iter().skip(1).any(|m| m.role == "user") {
        return None;
    }
    let mut output = None;
    for (group, names) in registry.requirements.iter().enumerate() {
        let Some(&first) = names.first() else {
            continue;
        };
        let name = names
            .iter()
            .copied()
            .find(|n| registry.get(n).is_some())
            .unwrap_or(first);
        let is_source = names.iter().all(|n| source(n));
        let images = if names.contains(&"vision_analysis") {
            &registry.image_inputs[..]
        } else {
            &[]
        };
        for image in images
            .iter()
            .map(|s| Some(s.as_str()))
            .chain(images.is_empty().then_some(None))
        {
            let status = evidence(turn, names, image);
            if matches!(status, Evidence::Verified) {
                continue;
            }
            let blocked = matches!(status, Evidence::Blocked) || registry.get(name).is_none();
            let gap = Missing {
                group,
                image: image.map(str::to_owned),
                name,
                source: is_source,
                blocked,
            };
            if blocked || is_source {
                return Some(gap);
            }
            if output.is_none() {
                output = Some(gap)
            }
        }
    }
    output
}

/// Pending input and unsuccessful authorization are not proof that a write
/// occurred. A missing/unknown receipt, however, must never cause a replay.
pub(super) fn duplicate_mutation(state: &AgentState, call: &ToolCall) -> bool {
    let name = call.function.name.as_str();
    if !matches!(
        name,
        "save_memory"
            | "update_memory"
            | "schedule_todo"
            | "write_file"
            | "edit_file"
            | "create_document"
            | "write_todos"
            | "bash"
    ) {
        return false;
    }
    let Some(turn) = state.turn_user_start.and_then(|i| state.messages.get(i..)) else {
        return false;
    };
    let Ok(args) = serde_json::from_str::<serde_json::Value>(&call.function.arguments) else {
        return false;
    };
    for (i, m) in turn
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == "assistant")
    {
        for old in m.tool_calls.iter().flatten() {
            if old.id == call.id {
                return false;
            }
            if old.function.name != name
                || !serde_json::from_str::<serde_json::Value>(&old.function.arguments)
                    .is_ok_and(|v| v == args)
            {
                continue;
            }
            let result = turn[i + 1..]
                .iter()
                .take_while(|m| m.role == "tool")
                .find(|m| {
                    m.tool_call_id.as_deref() == Some(&old.id) && m.name.as_deref() == Some(name)
                });
            if result
                .and_then(|m| m.content.as_deref())
                .is_none_or(|s| !matches!(receipt(name, s), Evidence::Absent))
            {
                return true;
            }
        }
    }
    false
}

pub(super) struct Pending {
    pub tool: &'static str,
    pub available: bool,
    attempted: bool,
    kind: &'static str,
}

pub(super) fn pending(
    state: &AgentState,
    registry: &ToolRegistry,
    tools: &[serde_json::Value],
) -> Option<Pending> {
    let kind = registry.turn_intent?;
    let expected: &[&'static str] = match kind {
        "image_memory" => &["save_memory", "update_memory"],
        "file_web_write" => &["write_file", "edit_file"],
        "create_document" | "interactive_lesson" => &["create_document"],
        "web_video" => &["open_url"],
        "web_read" => &["web_fetch", "open_url"],
        "file_search" => &["glob", "grep"],
        "todos" => &["write_todos"],
        "file_write" => &["write_file", "edit_file"],
        "file_edit" => &["edit_file", "write_file"],
        "file_content" => &["grep", "read_file"],
        "file_read" => &["read_file"],
        "web_search" => &["ai_search", "web_fetch"],
        "web_preview" => &["open_url"],
        "desktop_launch" => &["open_application"],
        "desktop_capture" => &["screenshot"],
        _ => return None,
    };
    let start = state.turn_user_start?;
    let turn = state.messages.get(start..)?;
    if turn.iter().skip(1).any(|m| m.role == "user") {
        return None;
    }
    let mut attempted = false;
    for call in turn
        .iter()
        .filter(|m| m.role == "assistant")
        .flat_map(|m| m.tool_calls.iter().flatten())
    {
        if !expected.contains(&call.function.name.as_str()) {
            continue;
        }
        if let Some(receipt) = turn.iter().find(|m| {
            m.role == "tool"
                && m.tool_call_id.as_deref() == Some(&call.id)
                && m.name.as_deref() == Some(&call.function.name)
        }) {
            let content = receipt.content.as_deref().unwrap_or_default();
            let data = serde_json::from_str::<serde_json::Value>(content).ok();
            if data.as_ref().is_some_and(|v| {
                v["status"] == "not_executed" && v["reason"] == "waiting_for_user_input"
            }) {
                continue;
            }
            attempted = true;
            if data.as_ref().is_some_and(|v| {
                v["status"] == "not_executed"
                    || v["verification_success"] == false
                    || v["tool_ok"] == false
            }) || content.starts_with("工具结果验证失败")
                || content.starts_with("无法读取文件 ")
                || content.starts_with("本轮没有开放工具")
            {
                continue;
            }
            // The two filesystem tools own these receipt prefixes. Do not
            // use a file's contents or an assistant's sentence as confirmation.
            match call.function.name.as_str() {
                "create_document"
                    if !data.is_some_and(|d| {
                        d["verified"] == true
                            && d["resource_id"].as_str().is_some_and(|id| !id.is_empty())
                    }) => {}
                "write_file" if !content.starts_with("文件已写入:") => {}
                "edit_file" if !content.starts_with("文件已编辑:") => {}
                _ => return None,
            }
        } else {
            attempted = true;
        }
    }
    let offered = expected.iter().copied().find(|name| {
        tools
            .iter()
            .any(|tool| tool["function"]["name"].as_str() == Some(*name))
    });
    let available = offered.is_some();
    Some(Pending {
        tool: offered.unwrap_or(expected[0]),
        available,
        attempted,
        kind,
    })
}

impl Pending {
    pub fn needs_action(&self, text: &str) -> bool {
        if self.kind == "image_memory" {
            return [
                "已记下",
                "记住了",
                "已保存",
                "已经记住",
                "记好了",
                "我会记住",
                "只有文字能力",
                "没有开放写入记忆",
                "没有记忆工具",
            ]
            .iter()
            .any(|s| text.contains(s));
        }
        if self.kind == "interactive_lesson" && self.available && !self.attempted {
            return true;
        }
        let lower = text.to_lowercase();
        let success = [
            "已创建",
            "已成功",
            "已经创建",
            "创建成功",
            "已新建",
            "已写入",
            "已保存",
            "已修改",
            "已更新",
            "已替换",
            "已完成",
            "写入成功",
            "保存成功",
            "已编辑",
            "已打开",
            "已启动",
            "已截取",
            "已截图",
            "已生成",
            "文档已",
            "已导出",
            "已播放",
            "正在播放",
            "开始播放",
            "已添加",
            "已整理成",
            "下载链接",
            "已读取",
            "已找到",
            "已检索",
            "已查询",
            "file created",
            "file saved",
            "successfully created",
            "i've created",
        ];
        let denied = [
            "未执行",
            "尚未",
            "还未",
            "没有",
            "未打开",
            "未成功",
            "未能",
            "未创建",
            "无法确认",
            "不能确认",
            "失败",
            "拒绝",
            "未授权",
        ];
        if denied.iter().any(|s| lower.contains(s)) {
            return false;
        }
        success.iter().any(|s| lower.contains(s))
            || (matches!(self.kind, "file_content" | "web_search") && !lower.contains(['?', '？']))
    }

    pub fn should_recover(&self, text: &str) -> bool {
        self.available
            && self.attempted
            && matches!(
                self.kind,
                "web_search" | "web_read" | "file_search" | "file_read" | "file_content"
            )
            && ![
                "权限",
                "授权",
                "登录",
                "验证码",
                "拒绝",
                "取消",
                "停止",
                "请提供",
                "？",
                "?",
            ]
            .iter()
            .any(|word| text.contains(word))
            && (self.needs_action(text)
                || ["失败", "无法", "未能", "没有找到", "没找到", "未找到"]
                    .iter()
                    .any(|word| text.contains(word)))
    }

    pub fn can_request_once(&self) -> bool {
        self.available && !self.attempted
    }
    pub fn unfinished(&self) -> &'static str {
        if !self.available {
            "本轮未提供完成该操作所需的工具。请在执行轨迹中查看本轮工具范围。"
        } else if self.attempted {
            "没有核实本轮操作成功。请查看执行记录，系统没有重复执行。"
        } else {
            "本轮没有实际执行所需的工具操作，任务尚未完成。"
        }
    }
}

/// Only the current turn's paired, verified resource may finish a lesson.
/// This also handles the first iteration after a full-approval resume.
pub(super) fn lesson_reply(state: &AgentState) -> Option<String> {
    let turn = state.messages.get(state.turn_user_start?..)?;
    let (result, prior) = turn.split_last()?;
    if result.role != "tool" || result.name.as_deref() != Some("create_document") {
        return None;
    }
    let call_id = result.tool_call_id.as_deref()?;
    let message = prior.iter().rev().find(|m| m.role != "tool")?;
    if message.role != "assistant" {
        return None;
    }
    let call = message
        .tool_calls
        .as_ref()?
        .iter()
        .find(|t| t.id == call_id && t.function.name == "create_document")?;
    let receipt: serde_json::Value = serde_json::from_str(result.content.as_deref()?).ok()?;
    if receipt["verified"] != true
        || receipt["kind"] != "interactive_page"
        || receipt["resource_id"].as_str()?.is_empty()
        || receipt["output_id"].as_str()?.is_empty()
    {
        return None;
    }
    let args: serde_json::Value = serde_json::from_str(&call.function.arguments).ok()?;
    let summary = args["summary"].as_str().unwrap_or_default().trim();
    if summary.is_empty() {
        Some(format!(
            "《{}》已生成。可以直接在下方操作，或点「追问此页」继续。",
            args["title"].as_str()?
        ))
    } else {
        Some(summary.to_owned())
    }
}

#[cfg(test)]
#[path = "turn_evidence/tests.rs"]
mod tests;
