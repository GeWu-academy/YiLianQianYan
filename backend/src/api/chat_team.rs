//! An explicit team turn invites a single second reader. The existing
//! delegation gateway owns approval, cancellation, accounting and execution.
use super::runtime::ChatRuntime;
use crate::{
    agent::subagent_runtime::LocalSubagentExecutor,
    api::chat_presets,
    app::state::{AppServer, DiscoveredSubagent},
    execution::context_manifest::{ContextManifest, ContextStatus},
    interaction::chat_understanding::{Domain, Role, Scope, Understanding},
    modules::{
        harness_profiles,
        task::{AgentId, AgentSource},
    },
    tools::{subagent::SubagentToolAdapter, trait_def::Tool},
};
use std::sync::Arc;

const KIND: &str = "official_team_member";

pub(super) fn requested(text: &str, workflow: Option<&str>) -> bool {
    if [
        "不用子代理",
        "不要子代理",
        "不要用子代理",
        "不要使用子代理",
        "禁止子代理",
        "禁止使用子代理",
        "不要团队协作",
        "不要调用",
        "不要委派",
        "仅自己",
        "不使用子代理",
        "自己回答",
        "不要联网",
    ]
    .iter()
    .any(|s| text.contains(s))
    {
        return false;
    }
    workflow == Some("multi-agent")
        || (workflow.is_none()
            && [
                "请团队协作",
                "请用团队",
                "让团队帮我",
                "让子代理",
                "请子代理",
                "使用子代理",
                "调用子代理",
                "请多智能体",
                "请协作组",
                "请让团队",
            ]
            .iter()
            .any(|s| text.trim_start().starts_with(s)))
}

pub(super) fn text_only(route: &Understanding, text: &str) -> bool {
    use crate::interaction::chat_understanding::Action;
    if route.tool_set().is_some()
        || route.reasons.iter().any(|r| {
            matches!(
                *r,
                "multi_tool" | "desktop_launch" | "skill_requested" | "skill_trigger_change"
            )
        })
    {
        return false;
    }
    if route.actions.contains(&Action::Execute)
        || route.domains.iter().any(|d| {
            matches!(
                d,
                Domain::Web | Domain::Image | Domain::Voice | Domain::Memory
            )
        })
    {
        return false;
    }
    route.scope == Scope::Conversation
        || [
            "无需查询",
            "不用查询",
            "只用一句",
            "仅根据以下",
            "仅根据这段",
            "只看这段",
            "不查资料",
            "仅复核",
        ]
        .iter()
        .any(|s| text.contains(s))
}

// Corroborate explicit integer operations independently of the reviewer.
// Leave dates, decimals, code and compound expressions to the main task.
fn arithmetic_evidence(text: &str) -> Option<String> {
    use std::sync::LazyLock;
    static PAIR: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r"(?:^|[^\d.,+\-*/×÷%])([0-9]{1,15})\s*(加上?|减去?|乘以?|除以|[+\-*/×÷])\s*([0-9]{1,15})(?:$|[^\d.,+\-*/×÷%])"
    ).expect("integer operation")
    });
    if ![
        "计算",
        "核对",
        "复核",
        "验算",
        "等于",
        "算一下",
        "求值",
        "是多少",
    ]
    .iter()
    .any(|s| text.contains(s))
    {
        return None;
    }
    if text.contains(['\x60', '(', ')', '（', '）', '%', '％']) {
        return None;
    }
    let compact = text
        .replace('−', "-")
        .split_whitespace()
        .collect::<String>();
    if compact
        .matches(['+', '-', '*', '/', '×', '÷', '加', '减', '乘', '除'])
        .count()
        != 1
    {
        return None;
    }
    let pair = PAIR.captures(&compact)?;
    let a: i128 = pair[1].parse().ok()?;
    let b: i128 = pair[3].parse().ok()?;
    let (op, value) = match &pair[2] {
        "加" | "加上" | "+" => ("+", a + b),
        "减" | "减去" | "-" => ("-", a - b),
        "乘" | "乘以" | "*" | "×" => ("×", a * b),
        "除以" | "/" | "÷" if b != 0 && a % b == 0 => ("÷", a / b),
        _ => return None,
    };
    Some(format!("{a} {op} {b} = {value}"))
}

pub(super) fn choose(route: &Understanding, text: &str) -> Role {
    if route.domains.contains(&Domain::Development)
        || ["代码", "调试", "编译", "程序", "接口", "测试用例"]
            .iter()
            .any(|s| text.contains(s))
    {
        Role::Development
    } else if route.domains.contains(&Domain::Writing)
        || ["写作", "文案", "改写", "润色", "措辞", "稿子", "讲稿"]
            .iter()
            .any(|s| text.contains(s))
    {
        Role::Creative
    } else {
        Role::Research
    }
}

fn tool_name(role: Role) -> &'static str {
    match role {
        Role::Development => "subagent_interaction_development",
        Role::Creative => "subagent_interaction_creative",
        _ => "subagent_interaction_research",
    }
}

fn attach(
    server: &AppServer,
    runtime: &mut ChatRuntime,
    role: Role,
) -> Result<&'static str, String> {
    let name = tool_name(role);
    if runtime.agent_id.as_deref() != Some("interaction-general") {
        return Err("当前角色不是协作组协调员。请在智能体页选择忆涟协作组。".into());
    }
    if runtime.model_pool_id.is_some() {
        return Err("团队委派需要指定一个对话模型，当前使用了模型池。".into());
    }
    let selection = harness_profiles::from_manifest(&server.db, Some(&runtime.context_manifest))?;
    if selection.as_ref().is_some_and(|s| !s.allows_tool(name)) {
        return Err("当前能力组合没有开放团队委派。可在能力组合中检查子代理工具。".into());
    }
    let coordinator = server
        .db
        .get_agent_definition(&AgentId::new("interaction-general").map_err(|e| e.to_string())?)?
        .filter(|a| a.enabled && a.source == AgentSource::Builtin)
        .ok_or("协调员已停用")?;
    if harness_profiles::chat_agent_tools(&coordinator)
        .is_some_and(|tools| !tools.iter().any(|t| t == name))
    {
        return Err("协调员未获团队委派权限。".into());
    }
    chat_presets::ensure(&server.db)?;
    let agent = chat_presets::get(
        &server.db,
        &AgentId::new(role.agent_id()).map_err(|e| e.to_string())?,
    )?
    .filter(|a| a.enabled && a.source == AgentSource::Builtin)
    .ok_or("协作成员目前不可用。")?;
    // Derive the child source from the already narrowed registry, including
    // role, mode, request-specific read restrictions and any active harness.
    let tools = runtime.tools.filtered(|tool| {
        matches!(
            tool,
            "read_file"
                | "grep"
                | "glob"
                | "ai_search"
                | "web_fetch"
                | "list_skills"
                | "load_skill"
        ) && agent.allowed_tools.iter().any(|allowed| allowed == tool)
    });
    let spec=DiscoveredSubagent{
        name:agent.id.to_string(),description:format!("{}独立复核本轮问题，向协调员回传证据和分歧。",agent.name),
        instructions:format!("{}\n你是独立复核成员。只处理给出的子问题。返回关键依据、一个可能遗漏的条件及建议。没有证据就标出待核实点。不能代表主智能体承诺已执行操作。",chat_presets::official_prompt(agent.id.as_str()).ok_or("成员提示缺失")?),
        allowed_tools:tools.all().into_iter().map(|t|t.name().to_owned()).collect(),
        path:"builtin:official-yilian".into(),model:None,workdir:None,
    };
    let executor = LocalSubagentExecutor::new(
        Arc::new(parking_lot::RwLock::new(runtime.config.clone())),
        server.workspace_root.clone(),
        Arc::new(tools),
        server.db.clone_connection(),
        server.audit_recorder.clone(),
        server.log_buffer.clone(),
        server.secret_resolver.clone(),
    )
    .with_slots(server.delegation_slots.clone());
    let adapter = SubagentToolAdapter::new_executable(&spec, Arc::new(executor))
        .map_err(|e| e.to_string())?;
    if adapter.name() != name || runtime.catalog.contains(name) || runtime.tools.get(name).is_some()
    {
        return Err("已有同名子代理，未替换现有工具。".into());
    }
    let mut parent = runtime.tools.filtered(|_| true);
    parent.turn_intent = runtime.tools.turn_intent;
    parent.requirements = runtime.tools.requirements.clone();
    parent.image_inputs = runtime.tools.image_inputs.clone();
    parent.transfer_plan = runtime.tools.transfer_plan.clone();
    parent.report_order = runtime.tools.report_order.clone();
    parent.register(Arc::new(adapter));
    runtime.catalog.insert(name.to_owned());
    runtime.tools = Arc::new(parent);
    runtime.prompt.push_str(&format!("\n已为本轮提供 {name}。只委派一次。独立核对成员返回的证据与建议，有分歧时以原始证据为准。拒绝、失败或无回执时请注明未获得复核，继续自己可做的部分。"));
    runtime.context_manifest.record(
        KIND,
        &spec.name,
        Some("team/v1".into()),
        ContextStatus::Resolved,
        0,
        Some(&agent.name),
    );
    Ok(name)
}

pub(super) fn prepare(
    server: &AppServer,
    runtime: &mut ChatRuntime,
    route: &Understanding,
    text: &str,
) -> Result<(&'static str, serde_json::Value), String> {
    if !matches!(route.scope, Scope::Conversation | Scope::Read | Scope::Work)
        || !route.constraints.is_empty()
        || route.memory_change
        || route.reasons.contains(&"offline")
        || route.uncertain_reference
        || text.chars().count() > 8000
        || crate::safety::contains_sensitive_content(text)
    {
        return Err("本轮有范围限制、上下文缺失或敏感内容，未将消息转交给协作成员。".into());
    }
    let name = attach(server, runtime, choose(route, text))?;
    let task = if let Some(evidence) = arithmetic_evidence(text) {
        runtime.prompt.push_str(&format!(
            "\n本机已独立计算 {evidence}。成员意见若与复算冲突，按复算结果更正。"
        ));
        format!("{text}\n本机算术核对结果为 {evidence}。请核验问题中的数量关系，保留准确数值。")
    } else {
        text.to_owned()
    };
    Ok((name, serde_json::json!({"task":task})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verified_arithmetic_and_scoped_review() {
        for (text, result) in [
            ("核对 37 减 9", "37 - 9 = 28"),
            ("复核 18 + 8 的结果", "18 + 8 = 26"),
            ("求值 12 乘以 9", "12 × 9 = 108"),
            ("计算 88/8", "88 ÷ 8 = 11"),
        ] {
            assert_eq!(arithmetic_evidence(text).as_deref(), Some(result));
        }
        for text in [
            "复核 2026-12-21",
            "核对 -2+3",
            "计算 2除以0",
            "计算 6.4+1",
            "计算 12345*6-1",
            "请生成一份报告",
        ] {
            assert_eq!(arithmetic_evidence(text), None);
        }
        assert!(!requested("不要使用子代理", Some("multi-agent")));
        assert!(requested("请团队协作核对结论", None));
        let prompt =
            "一共 24 本书，送给同学 5 本。请复核 24 减 5 的结果，只用一句中文回答，无需查询。";
        for mode in [
            crate::db::conversation_modes::WorkspaceMode::Auto,
            crate::db::conversation_modes::WorkspaceMode::Work,
        ] {
            let route = crate::interaction::chat_understanding::understand(
                prompt, None, false, false, mode,
            );
            assert!(text_only(&route, prompt), "{route:?}");
        }
    }
}

pub(super) fn restore(
    server: &AppServer,
    runtime: &mut ChatRuntime,
    manifest: &ContextManifest,
) -> Result<(), String> {
    if let Some(entry) = manifest.entries.iter().find(|entry| entry.kind == KIND) {
        let role = chat_presets::SPECIALISTS
            .into_iter()
            .find(|r| r.agent_id() == entry.source_id)
            .ok_or("协作成员已不可用")?;
        attach(server, runtime, role)?;
    }
    Ok(())
}
