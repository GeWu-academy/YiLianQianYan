//! Resolve explicit skill requests and previously approved profile rules before
//! selecting the role. The normal agent registry and gateway still decide access.
use crate::{
    app::state::AppServer,
    db::conversation_modes::WorkspaceMode,
    interaction::chat_understanding::{Action, Exchange, Scope, Understanding},
    tools::skill::triggers::{self, Binding},
};
use serde_json::{json, Value};

pub(super) type InitialCall = (&'static str, Value);

fn has(text: &str, terms: &[&str]) -> bool {
    terms.iter().any(|term| text.contains(term))
}

fn scene(text: &str) -> Option<&'static str> {
    if has(
        text,
        &[
            "审查代码",
            "代码审查",
            "代码评审",
            "review 代码",
            "code review",
        ],
    ) {
        return Some("code_review");
    }
    if has(text, &["翻译", "译成", "译为", "translate "]) {
        return Some("translation");
    }
    let document = has(
        text,
        &[
            "文档",
            "稿件",
            "文稿",
            "稿子",
            "论文",
            "文章",
            "段落",
            "正文",
            "文字",
            "文本",
            "报告",
            "摘要",
            "引言",
            "图表说明",
            "附件",
            ".docx",
            ".md",
            "这段话",
            "这段",
            "这篇",
            "原文",
        ],
    );
    if has(
        text,
        &[
            "润色",
            "改写",
            "重写",
            "校对",
            "修订",
            "改稿",
            "修改",
            "编辑",
            "帮我改",
            "优化",
            "调整",
        ],
    ) && (document || has(text, &["润色", "改稿", "改写"]))
        && !has(text, &["代码", "修改设置", "修改权限", "技能配置"])
    {
        return Some("document_edit");
    }
    if document
        && has(
            text,
            &["总结", "概括", "提炼", "提取摘要", "文档摘要", "归纳"],
        )
    {
        return Some("document_summary");
    }
    None
}

fn setting(text: &str) -> Option<bool> {
    if !has(
        text,
        &[
            "技能",
            "skill",
            "自动触发",
            "自动加载",
            "自动使用",
            "自动调用",
            "触发规则",
        ],
    ) || has(
        text,
        &[
            "怎么",
            "如何",
            "为什么",
            "能否",
            "是否",
            "有没有",
            "能不能",
            "不要设置",
            "别设置",
            "不要修改",
            "不要更改",
            "举例",
            "解释",
            "只读",
            "仅讨论",
            "请勿",
            "假如",
            "不要执行",
            "？",
            "?",
        ],
    ) {
        return None;
    }
    if has(
        text,
        &["取消", "关闭", "解绑", "停用", "移除规则", "不再", "不要再"],
    ) && has(text, &["自动", "规则", "触发", "绑定"])
    {
        return Some(false);
    }
    if has(
        text,
        &[
            "不要",
            "先别",
            "先不",
            "无需",
            "不用",
            "不触发",
            "别触发",
            "不自动",
            "禁止",
        ],
    ) {
        return None;
    }
    (has(
        text,
        &[
            "全局",
            "以后",
            "下次",
            "每次",
            "默认",
            "今后",
            "自动",
            "跨会话",
            "新会话",
            "绑定",
            "总是",
        ],
    ) && has(
        text,
        &[
            "触发",
            "调用",
            "使用",
            "加载",
            "应用",
            "绑定",
            "启用",
            "自动用",
            "就用",
        ],
    ))
    .then_some(true)
}

/// Match a request for the local catalog within a single instruction.
/// In "read this URL, don't install the skill" the verb belongs to the URL.
fn catalog_request(text: &str) -> bool {
    text.split(['，', ',', '。', '；', ';', '\n'])
        .any(|clause| {
            has(clause, &["技能", "skill", "触发规则"])
                && !has(
                    clause,
                    &[
                        "http://",
                        "https://",
                        "skill.md",
                        "不要",
                        "不用",
                        "别安装",
                        "禁止",
                        "不想",
                    ],
                )
                && has(
                    clause,
                    &[
                        "列出",
                        "有什么",
                        "有哪些",
                        "已安装",
                        "技能列表",
                        "可用技能",
                        "查找",
                        "搜索",
                        "查看",
                        "加载",
                        "读取",
                        "引用",
                        "触发",
                        "调用",
                        "使用",
                        "list_skills",
                        "load_skill",
                        "给我看",
                    ],
                )
        })
}

fn named_skill(server: &AppServer, text: &str) -> Option<String> {
    let catalog = server.skill_discovery.read();
    let mut found = catalog.all().into_iter().filter(|s| {
        let key = s.name.to_lowercase();
        text.match_indices(&key).any(|(i, _)| {
            let boundary = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':');
            !text[..i].chars().next_back().is_some_and(boundary)
                && !text[i + key.len()..].chars().next().is_some_and(boundary)
        })
    });
    let name = found.next()?.name.clone();
    found.next().is_none().then_some(name)
}

fn phrase_request(text: &str) -> Option<(&str, String)> {
    for marker in ["消息包含", "提到", "我说", "输入", "出现", "关键词"] {
        let Some((before, rest)) = text.split_once(marker) else {
            continue;
        };
        let rest = rest.trim_start_matches([' ', '：', ':']);
        for (open, close) in [('「', '」'), ('“', '”'), ('"', '"')] {
            if let Some((word, tail)) = rest.strip_prefix(open).and_then(|s| s.split_once(close)) {
                return Some((word, format!("{before}{marker} {tail}")));
            }
        }
    }
    None
}

pub(super) fn plan(
    server: &AppServer,
    conversation: &str,
    route: &mut Understanding,
    mode: WorkspaceMode,
    message: &str,
    draft: Option<(String, Binding)>,
) -> Result<Option<InitialCall>, String> {
    if mode == WorkspaceMode::Chat
        || !matches!(route.scope, Scope::Read | Scope::Work | Scope::Conversation)
        || route.reasons.contains(&"skill_install")
    {
        return Ok(None);
    }
    let text = message.trim().to_lowercase();
    let has_skill = has(
        &text,
        &["技能", "skill", "自动触发", "自动加载", "触发规则"],
    );
    let task = scene(&text);
    let phrase = phrase_request(&text);
    let command = phrase
        .as_ref()
        .map_or(text.as_str(), |(_, command)| command.as_str());
    let change = setting(command);
    let explicit = has_skill || has(&text, &["调用", "使用", "加载", "按照", "用 "]);
    let name = if explicit {
        named_skill(server, command)
    } else {
        None
    };
    let mut call = None;
    if let Some(enabled) = change {
        if !route.constraints.is_empty() {
            return Ok(None);
        }
        route.scope = Scope::Work;
        route.exchange = Exchange::Work;
        route.memory_change = false;
        route.reasons.push("skill_trigger_change");
        if !route.actions.contains(&Action::Execute) {
            route.actions.push(Action::Execute)
        }
        let target = match phrase {
            Some((word, _)) => Some(triggers::keyword_key(word)?),
            None => task.map(str::to_string),
        };
        if let Some(scene) = target {
            let mut selected = name;
            if selected.is_none()
                && has(
                    &text,
                    &[
                        "该技能",
                        "这个技能",
                        "刚才的技能",
                        "这个skill",
                        "刚才那个",
                        "上一个技能",
                        "它",
                    ],
                )
            {
                selected = triggers::recent_skill(&server.db, conversation)?;
            }
            if selected.is_none() && !enabled {
                selected = triggers::rules(&server.db)?
                    .get(&scene)
                    .map(|r| r.name.clone());
            }
            if let Some(name) = selected {
                call = Some((
                    "set_skill_trigger",
                    json!({"name":name,"scene":scene,"enabled":enabled}),
                ));
            }
        }
        return Ok(call);
    }
    if has(
        &text,
        &[
            "不使用技能",
            "不要用技能",
            "不用技能",
            "不要调用",
            "不要加载",
            "不要触发",
            "别用",
            "不要用 ",
            "不触发",
            "跳过技能",
            "不使用 ",
            "禁用技能",
            "本次不用",
            "跳过自动触发",
            "本次跳过",
        ],
    ) {
        route.reasons.push("skill_skipped");
        return Ok(None);
    }
    let request = has_skill && catalog_request(&text);
    if name.is_some()
        && has(
            &text,
            &["调用", "加载", "使用", "用 ", "按 ", "按照", "读取"],
        )
    {
        call = Some(("load_skill", json!({"name":name})));
    } else if request {
        call = Some(("list_skills", json!({"query":name.unwrap_or_default()})));
    } else if !has(
        &text,
        &[
            "不要修改",
            "不要润色",
            "不要改写",
            "不要翻译",
            "不用修改",
            "不用润色",
            "不用翻译",
            "不用改写",
            "别改",
            "不修改",
            "不必",
            "不需要",
            "只讨论",
            "仅讨论",
            "怎么",
            "如何",
            "为什么",
            "是否",
            "什么是",
            "如果",
            "触发规则",
            "自动触发",
            "说过",
            "能否",
            "能不能",
        ],
    ) {
        let mut rules = triggers::rules(&server.db)?;
        if let Some((key, binding)) = draft {
            rules.insert(key, binding);
        }
        if let Some(key) = triggers::matching_key(&text, task, &rules) {
            let binding = &rules[&key];
            route
                .sources
                .push(crate::interaction::chat_understanding::Source {
                    kind: "skill_rule",
                    id: key,
                });
            let discovery = server.skill_discovery.read();
            if discovery.get(&binding.name).is_some_and(|s| {
                Binding::for_skill(s) == *binding
                    && s.compatibility.runtime_ready
                    && s.path.is_file()
            }) {
                call = Some(("load_skill", json!({"name":binding.name})));
                route.reasons.push("skill_trigger_match");
            } else {
                route.reasons.push("skill_trigger_unavailable");
            }
        }
    }
    if call.is_some() {
        route.reasons.push("skill_requested");
        if route.scope == Scope::Conversation
            || (request
                && task.is_none()
                && !route.memory_change
                && !route.actions.contains(&Action::Produce)
                && !has(
                    &text,
                    &["并执行", "并运行", "并写", "再执行", "然后", "并保存"],
                ))
        {
            route.scope = Scope::Read;
            route.reasons.push("skill_only");
        }
    }
    Ok(call)
}

pub(super) fn matched_label(route: &Understanding) -> Option<String> {
    route
        .sources
        .iter()
        .find(|s| s.kind == "skill_rule")
        .and_then(|s| triggers::label(&s.id))
}

#[derive(serde::Deserialize)]
pub(crate) struct PreviewRequest {
    message: String,
    #[serde(default)]
    workspace_mode: WorkspaceMode,
    agent_id: Option<String>,
    draft: Option<PreviewDraft>,
}

#[derive(serde::Deserialize)]
struct PreviewDraft {
    keyword: String,
    name: String,
}

/// A new, ordinary conversation with a hypothetical rule. No conversation,
/// approval request, model invocation or skill execution is created.
pub(crate) async fn preview(
    axum::extract::State(server): axum::extract::State<std::sync::Arc<AppServer>>,
    axum::Json(input): axum::Json<PreviewRequest>,
) -> Result<axum::Json<Value>, (axum::http::StatusCode, String)> {
    evaluate_preview(&server, input)
        .await
        .map(axum::Json)
        .map_err(|e| (axum::http::StatusCode::BAD_REQUEST, e))
}

async fn evaluate_preview(
    server: &std::sync::Arc<AppServer>,
    input: PreviewRequest,
) -> Result<Value, String> {
    use crate::safety::{PolicyDecision, SecurityExecutionGateway, SecurityExecutionRequest};
    let mode = input.workspace_mode;
    let text = input.message.trim();
    if text.is_empty() {
        return Err("请输入一条测试消息。".into());
    }
    let mut previous = None;
    let proposal = if let Some(draft) = input.draft {
        let key = triggers::keyword_key(&draft.keyword)?;
        previous = triggers::rules(&server.db)?
            .get(&key)
            .map(|b| b.name.clone());
        let catalog = server.skill_discovery.read();
        let skill = catalog.get(&draft.name).ok_or("技能不存在，请刷新列表。")?;
        Some((key, Binding::for_skill(skill)))
    } else {
        None
    };
    let mut route =
        crate::interaction::chat_understanding::understand(text, None, false, false, mode);
    let planned = plan(server, "", &mut route, mode, text, proposal)?;
    let selected = input
        .agent_id
        .unwrap_or_else(|| route.role(mode).agent_id());
    let mut runtime =
        super::runtime::prepare_for_turn(server, None, None, None, Some(&selected), Some(&route))
            .await?;
    super::understanding::apply(&mut runtime, &route, text, None, &[]);
    let mut result = json!({"matched":matched_label(&route),"role":runtime.config.agent.name,
        "scope":route.scope,"previous":previous,"status":"no_match"});
    let Some(("load_skill", mut args)) = planned else {
        result["reason"] = json!(if mode == WorkspaceMode::Chat {
            "手动聊天模式不自动加载技能。"
        } else if route.reasons.contains(&"skill_skipped") {
            "这条消息明确要求跳过技能。"
        } else if route.reasons.contains(&"skill_trigger_unavailable") {
            "命中的技能已移除、来源改变或缺少宿主工具。"
        } else if route.reasons.contains(&"skill_trigger_change") {
            "这是修改规则的请求。试匹配不会保存规则。"
        } else {
            "没有匹配到自动加载规则。"
        });
        return Ok(result);
    };
    result["name"] = args["name"].clone();
    let Some(tool) = runtime.tools.get("load_skill") else {
        result["status"] = json!("unavailable");
        result["reason"] = json!("当前角色或能力组合未开放加载技能工具。");
        return Ok(result);
    };
    if let Err(reason) = tool.prepare_call_arguments("", &mut args) {
        result["status"] = json!("unavailable");
        result["reason"] = json!(reason);
        return Ok(result);
    }
    // Use the production policy and live grants without writing synthetic
    // audit events for a request that the user never actually submitted.
    let gateway = SecurityExecutionGateway::with_sandbox_and_registry(
        server.config.read().sandbox.clone(),
        &server.workspace_root,
        runtime.tools,
    )
    .with_permissions_config(server.config.clone())
    .with_db(std::sync::Arc::new(server.db.clone_connection()))
    .with_agent_context(runtime.agent_id)
    .with_grant_enforcement();
    let request = SecurityExecutionRequest {
        conversation_id: String::new(),
        tool_call_id: "skill-preview".into(),
        tool_name: "load_skill".into(),
        arguments: args,
        subject: gateway.react_subject(),
    };
    let (status, reason) = match gateway
        .evaluate(&request, crate::tools::RiskLevel::Low)
        .map_err(|e| e.to_string())?
    {
        PolicyDecision::Allow(_) => ("ready", "按当前权限，可以在回答前加载技能。"),
        PolicyDecision::RequireApproval(_) => ("approval", "读取技能需要你的确认。"),
        PolicyDecision::Deny(_) => (
            "denied",
            "读取被权限规则禁止。请检查默认和智能体的技能读取权限。",
        ),
    };
    result["status"] = json!(status);
    result["reason"] = json!(reason);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reading_a_remote_document_does_not_implicitly_list_local_skills() {
        assert!(!catalog_request(
            "请只读查看 https://example.org/skill.md，不要安装技能"
        ));
        assert!(!catalog_request("读取仓库里的 skill.md"));
        assert!(catalog_request("我想看看，有哪些可用技能"));
    }
    #[test]
    fn separates_rule_changes_from_questions_and_one_time_use() {
        let request = "我希望你全局适配一下呢，当我让你修改文档时，触发该技能";
        assert_eq!(setting(request), Some(true));
        assert_eq!(scene(request), Some("document_edit"));
        assert_eq!(setting("取消修改文档自动触发 good-story 技能"), Some(false));
        for s in [
            "这次用 good-story 技能修改文档",
            "怎么全局设置自动触发该技能？",
            "不要设置修改文档自动调用技能",
            "解释自动加载技能",
        ] {
            assert_eq!(setting(s), None, "{s}");
        }
        assert_eq!(scene("请润色这篇论文的引言"), Some("document_edit"));
        assert_eq!(scene("修改代码"), None);
        assert_eq!(scene("总结这份报告"), Some("document_summary"));
        assert_eq!(
            phrase_request("以后我说“项目复盘”时，调用技能 demo")
                .unwrap()
                .0,
            "项目复盘"
        );
        assert_eq!(
            phrase_request("请启用全局规则，消息包含「下月安排」时自动加载技能「demo」。")
                .unwrap()
                .0,
            "下月安排"
        );
    }
}
