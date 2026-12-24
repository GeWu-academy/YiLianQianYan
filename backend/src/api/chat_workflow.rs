//! Per-turn selection of chat templates. Executable graphs and their grants
//! remain owned by the workflow runner.
use crate::{
    db::{Database, Workflow},
    execution::context_manifest::{ContextManifest, ContextStatus},
    interaction::chat_understanding::{Domain, Scope, Understanding},
};

pub(super) struct Selection {
    pub id: String,
    pub label: String,
    pub source: &'static str,
    template: Option<Workflow>,
}

const EXPLAIN:&str = "用户要求深入讲解。围绕他要解决的具体问题组织答案。先讲核心区别和适用范围，再用一个贯穿全文的例子，从输入、原理到结果一步一步解释。涉及公式时解释每个符号并代入一组简单数字，让读者能跟算。遇到很多方法，先按目的分组，挑有代表性的方法深入比较，清楚说明各自适用条件、容易误用的反例和何时改选另一种方法。澄清容易混淆的名称或概念，不把经验建议说成必要条件。最后给出可操作的选择或验证步骤。遵守用户指定的范围和篇幅，避免只列名称或用术语循环解释。追问时就未讲懂的部分换角度举例。";

pub(super) fn style(text: &str) -> Option<&'static str> {
    let has = |words: &str| words.split_whitespace().any(|w| text.contains(w));
    if has("一句话 简单说 简短回答 简要回答 只给结论 只列名称 不要详细 不用详细 不必详细 无需详细 不需要详细 不用展开 不要展开 不必展开 简答"){
        return None;
    }
    has("详细 详解 讲透 展开讲 展开说 展开分析 展开解释 展开说明 深入讲 细讲 讲清楚 一步步讲 由浅入深 太简略 没讲懂").then_some(EXPLAIN)
}

/// Provide a short answer outline next to the topic on the temporary model
/// copy. Keep caller-specified structures and all stored messages intact.
pub(crate) fn project_lesson(
    messages: &mut [crate::integrations::llm::types::ChatMessage],
) -> bool {
    if !messages.first().is_some_and(|m| {
        m.role == "system" && m.content.as_deref().is_some_and(|s| s.contains(EXPLAIN))
    }) {
        return false;
    }
    let Some(text) = messages
        .last_mut()
        .filter(|m| m.role == "user")
        .and_then(|m| m.content.as_mut())
    else {
        return false;
    };
    if style(text).is_none()
        || [
            "今年",
            "今天",
            "明天",
            "昨天",
            "当前",
            "现在",
            "最新",
            "最近",
            "实时",
            "本周",
            "日期",
            "几点",
            "时区",
            "电脑",
            "设备",
            "本机",
            "指定格式",
            "按以下",
            "按这个",
            "只输出",
            "JSON",
            "格式要求",
        ]
        .iter()
        .any(|s| text.contains(s))
    {
        return false;
    }
    text.push_str("\n\n请按主题灵活分节，直接给出讲解。先用具体场景解释核心概念，接着用一个例子逐步推演，涉及计算时写出代入过程。最后比较适用条件、常见误区与验证方法。优先遵从我对篇幅和格式的要求。");
    true
}

// The language of the answer and the authority to act are independent.
// A request for a deeper explanation must not take away a named tool.
pub(super) fn plan_response(route: &mut Understanding, text: &str, question: bool) {
    use crate::interaction::chat_understanding::Action;
    if !question
        && !route.memory_change
        && route.tool_set().is_none()
        && matches!(route.scope, Scope::Conversation | Scope::Read | Scope::Work)
        && !route.reasons.iter().any(|s| {
            matches!(
                *s,
                "multi_tool" | "desktop_launch" | "skill_requested" | "skill_install"
            )
        })
        && [
            "只解释",
            "仅解释",
            "只讲原理",
            "只说原理",
            "仅做说明",
            "只要文字说明",
        ]
        .iter()
        .any(|s| text.contains(s))
    {
        route.scope = Scope::Conversation;
        route.reasons.push("explanation");
        return;
    }
    if !matches!(route.scope, Scope::Conversation | Scope::Work)
        || route.memory_change
        || route.tool_set().is_some()
        || route.uncertain_reference
        || route.reasons.iter().any(|r| {
            matches!(
                *r,
                "agenda_after_answer"
                    | "skill_requested"
                    | "skill_install"
                    | "multi_tool"
                    | "desktop_launch"
                    | "skill_trigger_change"
            )
        })
        || route.domains.iter().any(|d| {
            matches!(
                d,
                Domain::Web | Domain::Voice | Domain::Image | Domain::Research
            )
        })
        || [
            "工作区",
            "工作空间",
            "文件",
            "网页",
            "联网",
            "搜索",
            "查找",
            "浏览器",
            "附件",
            "待办",
            "日程",
            "技能",
            "调用",
            "运行",
            "执行",
            "打开",
            "提醒",
            "生成",
            "保存",
            "写入",
            "安装",
            "发给",
            "发消息",
            "桌面",
            "导出",
        ]
        .iter()
        .any(|s| text.contains(s))
    {
        return;
    }
    let recall = preference_question(text);
    let explanation = style(text).is_some()
        || (crate::agent::memory::consolidation::suppress_write(text)
            && ["这轮", "本轮", "这次", "仅本次"]
                .iter()
                .any(|s| text.contains(s))
            && ["偏好", "我喜欢", "我习惯", "我希望"]
                .iter()
                .any(|s| text.contains(s)))
        || ["简短回答", "一句话", "压缩成", "讲简单点", "只回答格式"]
            .iter()
            .any(|s| text.contains(s));
    if (explanation || recall) && !question && !route.actions.contains(&Action::Execute) {
        route.scope = Scope::Conversation;
        route.reasons.push("explanation");
        if style(text).is_some() {
            route.reasons.push("lesson");
        }
    } else if question && !route.actions.contains(&Action::Execute) {
        route.scope = Scope::Conversation;
    }
}

pub(super) fn preference_question(text: &str) -> bool {
    [
        "我喜欢",
        "我偏好",
        "我的偏好",
        "我习惯",
        "我更喜欢",
        "我的习惯",
        "我之前指定",
    ]
    .iter()
    .any(|s| text.contains(s))
        && ["什么", "哪", "怎么", "如何", "？", "?"]
            .iter()
            .any(|s| text.contains(s))
}

/// Bind only literal content and a single named, new workspace file. Other
/// edits and transformations stay with the agent and the normal tool loop.
pub(super) fn literal_file(text: &str, root: &std::path::Path) -> Option<serde_json::Value> {
    use std::sync::LazyLock;
    static LITERAL: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(concat!(
        r"^(?:请|麻烦)?(?:帮我)?(?:在工作区|在工作空间)?(?:新建|创建)(?:一个|一个名为)?(?:文件)?\s*",
        r"([\p{Han}\w-]+(?:\.[\p{Han}\w-]+)*\.(?:txt|md|csv))\s*[，,：:]\s*",
        r"(?:文件)?(?:内容|正文)(?:只写|为|写入|是|[：:])\s*(?:「([^」]+)」|“([^”]+)”|([a-zA-Z0-9_-]+))\s*[。！!]*$"
    )).unwrap()
    });
    let c = LITERAL.captures(text.trim())?;
    if root.join(&c[1]).try_exists().ok()? {
        return None;
    }
    let content = c.get(2).or_else(|| c.get(3)).or_else(|| c.get(4))?.as_str();
    Some(serde_json::json!({"path":c[1],"content":content}))
}

fn automatic(route: &Understanding, text: &str) -> &'static str {
    if !matches!(route.scope, Scope::Read | Scope::Work) || route.memory_change {
        return "react-default";
    }
    let contains = |terms: &[&str]| terms.iter().any(|term| text.contains(term));
    if route.reasons.contains(&"create_document") {
        return "doc-generate";
    }
    if contains(&[
        "代码审查",
        "审查代码",
        "审查这段代码",
        "代码评审",
        "代码审阅",
        "review代码",
        "code review",
    ]) {
        "code-review"
    } else if route.scope == Scope::Work
        && contains(&[
            "生成文档",
            "生成项目文档",
            "生成接口文档",
            "生成README",
            "编写README",
            "撰写项目文档",
        ])
    {
        "doc-generate"
    } else if route.domains.contains(&Domain::Research)
        || contains(&["深度研究", "深入调研", "多源核实", "交叉验证资料"])
    {
        "research"
    } else {
        "react-default"
    }
}

pub(super) fn select(
    db: &Database,
    route: &Understanding,
    text: &str,
    requested: Option<&str>,
    tool: Option<&str>,
) -> Selection {
    let built_in = match tool {
        None if route.reasons.contains(&"interactive_lesson") => {
            Some(("interactive-lesson", "互动讲解"))
        }
        None if route.reasons.contains(&"page_question") => Some(("page-question", "结合页面解答")),
        Some("schedule_todo") => Some(("agenda", "今日计划")),
        Some("write_file") => Some(("file-write", "写入文件")),
        Some("ask_user") if route.reasons.contains(&"agenda_after_answer") => {
            Some(("agenda-answer", "确认后加入待办"))
        }
        Some("ask_user") => Some(("question", "等待回复")),
        Some("save_memory" | "update_memory") => Some(("memory", "记忆更新")),
        Some("ai_search") => Some(("web-search", "公开信息查询")),
        Some(n) if n.starts_with("subagent_interaction_") => Some(("multi-agent", "忆涟协作组")),
        Some(_) => Some(("skill", "技能执行")),
        None => None,
    };
    if let Some((id, label)) = built_in {
        return Selection {
            id: id.into(),
            label: label.into(),
            source: if requested == Some(id) {
                "manual"
            } else {
                "auto"
            },
            template: None,
        };
    }
    let selected = requested
        .filter(|s| !s.is_empty())
        .and_then(|id| db.get_workflow(id).ok().flatten());
    let (source, template) = match selected {
        Some(wf) => ("manual", Some(wf)),
        None => (
            "auto",
            db.get_workflow(automatic(route, text)).ok().flatten(),
        ),
    };
    let Some(wf) = template else {
        return Selection {
            id: "react-default".into(),
            label: "日常对话".into(),
            source: "auto",
            template: None,
        };
    };
    let standard = wf.id == "react-default";
    Selection {
        id: wf.id.clone(),
        label: if standard {
            "日常对话".into()
        } else {
            wf.name.clone()
        },
        source,
        template: (!standard || source == "manual").then_some(wf),
    }
}
impl Selection {
    pub(super) fn record(&self, manifest: &mut ContextManifest) {
        manifest.record(
            "chat_workflow",
            &self.id,
            Some(self.source.into()),
            ContextStatus::Resolved,
            0,
            Some(&self.label),
        );
        if let Some(template) = &self.template {
            manifest.record(
                "chat_workflow_revision",
                &template.id,
                Some(template.updated_at.to_string()),
                ContextStatus::Resolved,
                0,
                None,
            );
        }
    }

    pub fn append_prompt(&self, prompt: &mut String) {
        if self.id == "multi-agent" {
            prompt.push_str("\n协作组工作流：只有已经收到成员成功返回的内容才能标为协作意见。若本轮没有委派工具或审批未通过，请明确说明没有委派并直接完成能做的工作。");
            return;
        }
        if self.id == "doc-generate" {
            prompt.push_str("\n文档交付：按用户指定的格式和受众组织材料；Word 和交互页面优先用本轮开放的 create_document 生成真实附件，核对回执。要求修改已有文件时保留原格式并核对变更。");
            return;
        }
        let Some(wf) = &self.template else { return };
        prompt.push_str(&format!("\n\n## 当前工作流\n\n{}\n{}\n{}\n{}\n按本轮请求使用以上工作流，遵守本轮工具范围与用户限制。",wf.name,wf.description,wf.nodes.join(" → "),wf.system_prompt_extra));
    }
}

/// Keep the selected workflow across questions and approvals without silently
/// adopting an edited template or the account's currently selected workflow.
pub(super) fn restore(
    db: &Database,
    previous: &ContextManifest,
    prompt: &mut String,
    manifest: &mut ContextManifest,
) -> Result<(), String> {
    let Some(entry) = previous
        .entries
        .iter()
        .find(|e| e.kind == "chat_workflow" && e.status == ContextStatus::Resolved)
    else {
        return Ok(());
    };
    manifest.entries.push(entry.clone());
    let mut template = None;
    if let Some(revision) = previous
        .entries
        .iter()
        .find(|e| e.kind == "chat_workflow_revision" && e.source_id == entry.source_id)
    {
        let row = db
            .get_workflow(&entry.source_id)
            .map_err(|e| e.to_string())?;
        let mut copied = revision.clone();
        template = row.filter(|w| {
            revision.version.as_deref().and_then(|s| s.parse().ok()) == Some(w.updated_at)
        });
        if template.is_none() {
            copied.status = ContextStatus::Unavailable;
            copied.reason = Some("工作流已变更，未加载新版提示词".into());
        }
        manifest.entries.push(copied);
    }
    let selected = Selection {
        id: entry.source_id.clone(),
        label: entry.reason.clone().unwrap_or_default(),
        source: "resume",
        template,
    };
    selected.append_prompt(prompt);
    Ok(())
}
