use super::*;

pub(super) fn failed_vision_text(text: &str) -> bool {
    // Older builds persisted the provider error or the summary marker as
    // ordinary text. Neither is evidence of a complete observation.
    text.is_empty()
        || matches!(text, "识图未返回文本" | "识图服务返回空内容")
        || text.ends_with("\n(输出已截断，完整内容已展示在界面中)")
        || text.starts_with("工具结果验证失败。")
}

pub(in super::super) fn has_failed_vision(state: &AgentState) -> bool {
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

pub(in super::super) fn receipt(name: &str, content: &str) -> Evidence {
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
