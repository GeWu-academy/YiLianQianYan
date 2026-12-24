use super::*;

pub(super) fn apply_scope(
    runtime: &mut ChatRuntime,
    scope: Scope,
    version: Option<&str>,
    history_value: bool,
) {
    let offline = version.is_some_and(|v| v.starts_with("offline/"));
    let version = version.map(|v| v.strip_prefix("offline/").unwrap_or(v));
    let history_value = history_value || version == Some("cooperate-history/v1");
    let version = version.map(|v| {
        if v == "cooperate-history/v1" {
            "cooperate/v1"
        } else {
            v
        }
    });
    let focused = version.and_then(chat_understanding::tool_sets::by_version);
    let joint = version.and_then(composition::Plan::decode);
    let mut scoped = runtime.tools.filtered(|name| {
        if offline
            && (matches!(
                name,
                "ai_search"
                    | "web_fetch"
                    | "http_request"
                    | "download_image"
                    | "open_url"
                    | "vision_analysis"
                    | "image_generation"
            ) || name.starts_with("visible_browser_"))
        {
            return false;
        }
        if scope == Scope::Read && !chat_understanding::allows_read_tool(name) {
            return false;
        }
        if version.is_some_and(|v| v.starts_with("joint/")) {
            return joint
                .as_ref()
                .is_some_and(|p| p.scope() == scope && p.allows(name));
        }
        if version == Some("interactive-lesson/v1") {
            return scope == Scope::Work && name == "create_document";
        }
        if let Some(set) = focused {
            if set.reason.starts_with("cooperate") {
                return name == "ask_user"
                    || set.tools.contains(&name)
                        && match scope {
                            Scope::SoftwareRead => matches!(
                                name,
                                "software_sessions"
                                    | "software_observe"
                                    | "read_file"
                                    | "grep"
                                    | "glob"
                            ),
                            Scope::SoftwareControl => true,
                            Scope::Work => name != "software_control",
                            _ => false,
                        };
            }
            return name == "ask_user"
                || (set.tools.contains(&name)
                    && (scope == Scope::Work
                        || scope == Scope::Read && chat_understanding::allows_read_tool(name)));
        }
        if version == Some(DIRECT_REPLY) {
            return false;
        }
        if version == Some("agenda-answer/v1") {
            return name == "ask_user" || (scope == Scope::Work && name == "schedule_todo");
        }
        if version == Some("agenda/v1") {
            return scope == Scope::Work && name == "schedule_todo";
        }
        if version == Some("desktop-launch/v1") {
            return name == "ask_user" || (scope == Scope::Work && name == "open_application");
        }
        if name == "set_skill_trigger" {
            return scope == Scope::Work && version == Some("skill-config/v1");
        }
        if matches!(version, Some("skill-config/v1" | "skill-read/v1")) {
            return matches!(name, "list_skills" | "load_skill" | "ask_user");
        }
        if name == "install_skill" {
            return scope == Scope::Work && version == Some("skill-install/v1");
        }
        if version == Some("skill-install/v1") {
            return matches!(
                name,
                "web_fetch"
                    | "read_file"
                    | "write_file"
                    | "edit_file"
                    | "glob"
                    | "grep"
                    | "load_skill"
                    | "list_skills"
                    | "write_todos"
                    | "ask_user"
            );
        }
        if matches!(name, "save_memory" | "update_memory") {
            return matches!(version, Some("memory" | "memory/v2"));
        }
        match scope {
            Scope::WechatSend => matches!(
                name,
                "software_wechat_send" | "ask_user" | "software_sessions"
            ),
            Scope::Conversation => {
                name == "ask_user"
                    || (version == Some("evidence/v1") && matches!(name, "ai_search" | "web_fetch"))
            }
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
    });
    scoped.turn_intent = if let Some(plan) = joint {
        scoped.requirements = plan.requirements();
        Some("composite")
    } else if let Some(set) = focused.filter(|set| set.reason.starts_with("cooperate")) {
        Some(match (scope, set.reason) {
            (Scope::SoftwareControl, "cooperate") if history_value => "cooperate_history",
            (Scope::SoftwareControl, "cooperate_input") | (Scope::Work, "cooperate_output") => {
                set.reason
            }
            _ => "cooperate",
        })
    } else if version == Some("evidence/v1") {
        Some("evidence_choice")
    } else if scope == Scope::SoftwareControl {
        Some("software_control")
    } else if version == Some("agenda-answer/v1") {
        Some("agenda_after_answer")
    } else {
        focused
            .map(|set| set.reason)
            .or_else(|| (version == Some("desktop-launch/v1")).then_some("desktop_launch"))
    };
    runtime.tools = Arc::new(scoped);
    if version != Some(DIRECT_REPLY) {
        let mut names: Vec<_> = runtime.tools.all().into_iter().map(|t| t.name()).collect();
        names.sort_unstable();
        let list = if names.is_empty() {
            "无".into()
        } else {
            names.join("、")
        };
        runtime.prompt.push_str(&format!("\n本轮实际开放工具为 {list}。历史记录和技能说明可能包含本轮未开放的工具。工具未开放时不要反复调用，也不要声称用户拒绝了操作。"));
    }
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

// This flag offers a decision to the answering model. It does not classify a
// topic, prescribe a search query or start a network request.
pub(in super::super) fn enable_fact_check(
    route: &mut Understanding,
    text: &str,
    previous: Option<&str>,
) {
    let private = |s: &str| {
        crate::safety::contains_sensitive_content(s)
            || chat_understanding::public_lookup::offline(s)
    };
    if route.tool_set().is_none() && (private(text) || previous.is_some_and(private)) {
        if !route.reasons.contains(&"offline") {
            route.reasons.push("offline");
        }
        return;
    }
    if !matches!(route.scope, Scope::Conversation | Scope::Read)
        || route.memory_change
        || route.composition.is_some()
        || route.tool_set().is_some()
        || !route.constraints.is_empty()
        || route.reasons.iter().any(|r| {
            matches!(
                *r,
                "offline"
                    | "provided_attachment"
                    | "question_first"
                    | "annotation_question"
                    | "page_question"
                    | "skill_requested"
                    | "skill_only"
                    | "skill_trigger_change"
                    | "resolved_history_value"
            )
        })
    {
        return;
    }
    route.reasons.push("evidence_choice");
}
