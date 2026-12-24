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

fn failed_vision_text(text: &str) -> bool {
    // Older builds persisted the provider error or the summary marker as
    // ordinary text. Neither is evidence of a complete observation.
    text.is_empty()
        || matches!(text, "识图未返回文本" | "识图服务返回空内容")
        || text.ends_with("\n(输出已截断，完整内容已展示在界面中)")
        || text.starts_with("工具结果验证失败。")
}

pub(super) fn has_failed_vision(state: &AgentState) -> bool {
    let Some(turn) = state.turn_user_start.and_then(|i| state.messages.get(i..)) else {
        return false;
    };
    turn.iter()
        .rev()
        .take_while(|message| message.role != "user")
        .filter(|message| {
            message.role == "tool" && message.name.as_deref() == Some("vision_analysis")
        })
        .any(|message| {
            let text = message.content.as_deref().unwrap_or_default().trim();
            failed_vision_text(text)
                || serde_json::from_str::<serde_json::Value>(text)
                    .is_ok_and(|meta| meta["status"] == "failed" && meta["verified"] == false)
        })
}

pub(super) fn receipt(name: &str, content: &str) -> Evidence {
    let text = content.trim();
    if name == "vision_analysis" && failed_vision_text(text) {
        return Evidence::Blocked;
    }
    let meta = serde_json::from_str::<serde_json::Value>(text).ok();
    if meta.as_ref().is_some_and(|v| {
        v["status"] == "not_executed"
            && matches!(
                v["reason"].as_str(),
                Some("waiting_for_user_input" | "observation_required" | "tool_not_offered")
            )
    }) {
        return Evidence::Absent;
    }
    if meta.as_ref().is_some_and(|v| {
        matches!(
            v["status"].as_str(),
            Some("not_executed" | "result_unknown" | "denied" | "error" | "failed")
        )
    }) || [
        "已保存的权限规则禁止",
        "当前权限策略禁止",
        "安全检查未完成",
        "Approval cancelled",
        "Approval rejected",
        "操作被拒绝",
        "用户拒绝",
        "用户取消",
        "拒绝了操作",
        "已取消",
        "用户已拒绝",
    ]
    .iter()
    .any(|p| text.starts_with(p))
    {
        return Evidence::Blocked;
    }
    if text.starts_with("工具 ") && text.contains("被跳过，未执行") {
        return Evidence::Absent;
    }
    let success = !(text.is_empty()
        || meta.as_ref().is_some_and(|v| {
            v["verification_success"] == false
                || v["tool_ok"] == false
                || v["verified"] == false
                || v["ok"] == false
        })
        || [
            "工具结果验证失败",
            "无法读取文件 ",
            "本轮没有开放工具",
            "本轮无法",
            "工具调用失败",
            "缺少执行权限",
            "Invalid tool",
        ]
        .iter()
        .any(|p| text.starts_with(p)))
        && match name {
            "write_file" => text.starts_with("文件已写入:"),
            "edit_file" => text.starts_with("文件已编辑:"),
            "create_document" => meta.as_ref().is_some_and(|v| {
                v["verified"] == true && v["resource_id"].as_str().is_some_and(|id| !id.is_empty())
            }),
            "save_memory" | "update_memory" => {
                text.contains("（ID：")
                    && (text.starts_with("已保存为")
                        || text.starts_with("已纠正原记忆")
                        || text.starts_with("已撤回原记忆")
                        || text.contains("已有相同记忆，未重复保存"))
            }
            "schedule_todo" => [
                "已加入待办",
                "已更新原待办",
                "已更新待办提醒",
                "这条待办已在清单中",
            ]
            .iter()
            .any(|p| text.starts_with(p)),
            "write_todos" => text.starts_with("## 待办事项"),
            "software_observe" => text.starts_with("observation_id="),
            "glob" | "grep" => !text.starts_with("未找到匹配"),
            _ => true,
        };
    if success {
        Evidence::Verified
    } else if source(name) {
        Evidence::Absent
    } else {
        Evidence::Blocked
    }
}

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
mod tests {
    use super::*;
    fn append(state: &mut AgentState, id: &str, name: &str, args: serde_json::Value, text: &str) {
        let call=serde_json::from_value(serde_json::json!({"id":id,"type":"function","function":{"name":name,"arguments":args.to_string()}})).unwrap();
        state.add_assistant_message(None, Some(vec![call]));
        state.add_tool_result(id.into(), name.into(), text.into());
    }
    #[test]
    fn combined_inputs_and_alternative_outputs_require_separate_receipts() {
        let mut registry = ToolRegistry::with_defaults(".");
        registry.requirements = vec![
            &["read_file"],
            &["glob", "grep"],
            &["write_file", "edit_file"],
        ];
        let mut state = AgentState::new("test".into());
        append(
            &mut state,
            "old",
            "read_file",
            serde_json::json!({}),
            "prior",
        );
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("查找、读取并写入".into());
        assert_eq!(missing(&state, &registry).unwrap().group, 0);
        append(
            &mut state,
            "read",
            "read_file",
            serde_json::json!({}),
            "contents",
        );
        assert_eq!(missing(&state, &registry).unwrap().group, 1);
        append(
            &mut state,
            "g",
            "grep",
            serde_json::json!({}),
            "source: line",
        );
        let gap = missing(&state, &registry).unwrap();
        assert!(!gap.source && !gap.blocked && gap.group == 2);
        append(
            &mut state,
            "q",
            "write_file",
            serde_json::json!({}),
            r#"{"status":"not_executed","reason":"waiting_for_user_input"}"#,
        );
        assert!(!missing(&state, &registry).unwrap().blocked);
        append(
            &mut state,
            "edit",
            "edit_file",
            serde_json::json!({}),
            "文件已编辑: notes.txt",
        );
        assert!(missing(&state, &registry).is_none());
    }
    #[test]
    fn vision_transcript_keeps_last_field_beyond_summary_limit() {
        let body = format!("{}\nlast field: Ω", "文".repeat(8192));
        let full = tool_content_for_model("vision_analysis", &body);
        assert_eq!(full, body);
        assert!(matches!(
            receipt("vision_analysis", &full),
            Evidence::Verified
        ));
        let summary = tool_content_for_model("read_file", &body);
        assert!(!summary.contains("last field"));
        assert!(matches!(
            receipt("vision_analysis", &summary),
            Evidence::Blocked
        ));
        assert!(matches!(receipt("read_file", &summary), Evidence::Verified));
    }

    #[test]
    fn failed_vision_is_not_evidence_on_resume_or_in_another_turn() {
        let mut state = AgentState::new("test".into());
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("读取图片".into());
        let failure = failed_tool_content("vision_analysis", "服务没有返回可用内容".into());
        append(
            &mut state,
            "model-call-1",
            "vision_analysis",
            serde_json::json!({"resource_id":"r"}),
            &failure,
        );
        assert!(has_failed_vision(&state));
        assert!(matches!(
            receipt("vision_analysis", &failure),
            Evidence::Blocked
        ));
        assert!(matches!(
            receipt("vision_analysis", "识图未返回文本"),
            Evidence::Blocked
        ));
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("继续其他工作".into());
        assert!(!has_failed_vision(&state));
    }

    #[test]
    fn each_bound_image_requires_its_own_observation() {
        let mut registry = ToolRegistry::with_defaults(".");
        registry.requirements = vec![&["vision_analysis"], &["write_file"]];
        registry.image_inputs = vec!["a".into(), "b".into()];
        let mut state = AgentState::new("test".into());
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("读取两张图片".into());
        for (id, image) in [("one", "a"), ("again", "a"), ("unrelated", "c")] {
            append(
                &mut state,
                id,
                "vision_analysis",
                serde_json::json!({"resource_id":image}),
                "content",
            );
        }
        assert_eq!(
            missing(&state, &registry).unwrap().image.as_deref(),
            Some("b")
        );
        append(
            &mut state,
            "two",
            "vision_analysis",
            serde_json::json!({"resource_id":"b"}),
            "content",
        );
        assert_eq!(missing(&state, &registry).unwrap().name, "write_file");
    }
    #[test]
    fn an_unknown_or_denied_write_is_not_repeated() {
        let mut registry = ToolRegistry::with_defaults(".");
        registry.requirements = vec![&["write_file"]];
        for content in [
            "当前权限策略禁止使用 write_file",
            r#"{"status":"result_unknown"}"#,
            "文件已写入: notes.txt",
        ] {
            let mut state = AgentState::new("test".into());
            state.set_turn_user_start(state.messages.len());
            state.add_user_message("交付".into());
            append(
                &mut state,
                "old",
                "write_file",
                serde_json::json!({"path":"notes.txt"}),
                content,
            );
            let mut call = state.messages[state.messages.len() - 2]
                .tool_calls
                .as_ref()
                .unwrap()[0]
                .clone();
            call.id = "new".into();
            assert!(duplicate_mutation(&state, &call));
            if !content.starts_with("文件已写入:") {
                assert!(missing(&state, &registry).unwrap().blocked)
            }
        }
        assert!(interrupted("需要授权后继续。"));
        assert!(interrupted("请确认保存范围？"));
    }
    #[test]
    fn lesson_completion_requires_real_current_receipt() {
        let mut state = AgentState::new("lesson".into());
        state.set_turn_user_start(1);
        state.add_user_message("给我详细讲解圆的面积".into());
        let call=serde_json::from_value(serde_json::json!({"id":"p","type":"function","function":{"name":"create_document","arguments":r#"{"title":"圆","summary":"半径增加一倍，面积变为四倍。"}"#}})).unwrap();
        state.add_assistant_message(None, Some(vec![call]));
        assert!(lesson_reply(&state).is_none());
        state.add_tool_result("p".into(), "create_document".into(), "拒绝了操作".into());
        assert!(lesson_reply(&state).is_none());
        state.messages.last_mut().unwrap().content = Some(
            r#"{"kind":"interactive_page","resource_id":"r","output_id":"o","verified":true}"#
                .into(),
        );
        assert_eq!(
            lesson_reply(&state).as_deref(),
            Some("半径增加一倍，面积变为四倍。")
        );
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("再多给一个例子".into());
        assert!(lesson_reply(&state).is_none());
    }
    #[test]
    fn waiting_for_an_answer_is_not_a_failed_or_successful_action() {
        let mut registry = ToolRegistry::with_defaults(".");
        registry.turn_intent = Some("create_document");
        let tools = [serde_json::json!({"function":{"name":"create_document"}})];
        let mut state = AgentState::new("test".into());
        state.set_turn_user_start(1);
        state.add_user_message("制作 Word".into());
        let call=serde_json::from_value(serde_json::json!({"id":"d","type":"function","function":{"name":"create_document","arguments":"{}"}})).unwrap();
        state.add_assistant_message(None, Some(vec![call]));
        state.add_tool_result(
            "d".into(),
            "create_document".into(),
            r#"{"status":"not_executed","reason":"waiting_for_user_input"}"#.into(),
        );
        let unstarted = pending(&state, &registry, &tools).unwrap();
        assert!(unstarted.can_request_once() && unstarted.needs_action("已生成 Word"));
        state.messages.last_mut().unwrap().content = Some("操作被拒绝".into());
        assert!(!pending(&state, &registry, &tools)
            .unwrap()
            .can_request_once());
        state.messages.last_mut().unwrap().content =
            Some(r#"{"verified":true,"resource_id":"actual"}"#.into());
        assert!(pending(&state, &registry, &tools).is_none());
    }
    #[test]
    fn an_unexecuted_file_claim_gets_no_credit_from_history_or_another_tool() {
        let mut registry = ToolRegistry::with_defaults(".");
        registry.turn_intent = Some("file_write");
        let tools = registry.to_openai_tools();
        let mut state = AgentState::new("test".into());
        state.add_tool_result(
            "previous".into(),
            "write_file".into(),
            "文件已写入: old.txt".into(),
        );
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("创建 copy.txt".into());
        let missing = pending(&state, &registry, &tools).unwrap();
        assert!(missing.needs_action("已创建文件 copy.txt，内容为 SPRING-526。"));
        assert!(!missing.needs_action("用户拒绝，未执行。"));
        assert!(!missing.needs_action("请提供文件名。"));
        assert!(!pending(&state, &registry, &[]).unwrap().can_request_once());
        let call=serde_json::from_value(serde_json::json!({"id":"op","type":"function","function":{"name":"write_file","arguments":"{}"}})).unwrap();
        state.add_assistant_message(None, Some(vec![call]));
        state.add_tool_result("op".into(), "write_file".into(), "写入失败".into());
        let failed = pending(&state, &registry, &tools).unwrap();
        assert!(!failed.can_request_once());
        state.messages.last_mut().unwrap().content = Some("文件已写入: copy.txt (10 字符)".into());
        assert!(pending(&state, &registry, &tools).is_none());
    }
}
