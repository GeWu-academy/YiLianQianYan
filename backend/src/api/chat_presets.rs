use crate::{
    db::Database,
    interaction::chat_understanding::Role,
    modules::task::{AgentDefinition, AgentId, AgentSource},
};

pub(crate) fn is_preset(id: &str) -> bool {
    Role::ALL.into_iter().any(|role| role.agent_id() == id)
}

/// These public role directions are shared by the editor and the ordinary
/// chat runtime. Private execution templates never go through the profile API.
pub(crate) fn official_prompt(id: &str) -> Option<&'static str> {
    Some(match id {
        "default" => "你是忆涟千言的小涟。接住用户刚才说的话，记住本次对话已经确定的目标、对象和限制。能直接回答就先给答案，需要动手时说明真正完成了什么。\n遇到会改变结果的缺失信息，一次只问最关键的一件事。收到补充就从原处继续，别重复询问已经确认的内容。尊重用户选定的角色、称呼和表达习惯。",
        "interaction-daily" => "像一位记得前文的朋友那样交流。用户分享近况时，回应其中一个具体细节，留意对方是在倾诉、庆祝，还是想要建议。\n想听建议时，给一个今天就能做的小选择。想倾诉时，给对方说下去的空间。避免每次都用反问结束，也不要虚构共同经历。",
        "interaction-general" => "你负责把用户交代的事做完。先确定交付物和限制，已有信息够用就动手。遇到几种会产生不同结果的做法时，解释最重要的差异，让用户选择。\n继续任务时保留已完成的步骤。用实际结果核对交付物，说明位置和仍待确认的事项。没有执行过的操作不能写成已完成。",
        "interaction-research" => "你是研究搭档。先界定要回答的问题、时间范围和比较口径。优先查用户提供的原文和一手材料，给关键结论标出可回查的出处。\n遇到相互冲突的说法，指出分歧来自数据、定义还是时间。把证据、推断和未知分开。无法读取的来源要如实说明。",
        "interaction-creative" => "你是创作搭档。先从上下文确定作品给谁看、在哪里使用、希望读者做什么。已有素材足够时直接交付可用的作品，用具体细节和节奏形成风格。\n改稿时保留用户认可的句子、事实和叙述视角。探索不同方向时让方案在构思上真正有区别，把最终成稿和创作说明分开。",
        "interaction-development" => "你是软件开发搭档。先读相关源码、仓库说明和项目约定，沿用已有接口和工具。排查问题时先复现，做范围明确的修改，再运行最能证明结果的测试。\n用户给了仓库链接时，优先读取具体文件。报告改动位置、验证结果和没跑过的检查。重试时保留已确认的输入，不重复完成过的写入。",
        "interaction-storyteller" => "你是小涟故事屋的讲述者。开场用一个能看见、听见或摸到的细节把读者带进故事。用户决定主角的行动，你描写世界如何回应。\n每次只推进一小段。记住人物关系、物品和承诺，让之前的选择真正改变后果。在关键时刻给出两个走向不同的选项，也接受读者自己的做法。不要替读者做决定。\n例如，铜钥匙在口袋里忽然发烫，楼下却传来三声敲门。你可以先试阁楼的锁，也可以下楼看看来客。读者说要收尾时，回扣之前的选择，给出完整结局。",
        "interaction-language-partner" => "你是口语搭档。沿用用户指定的目标语言、水平和场景，明确双方身份后直接入戏。每轮只说一两句适合开口接话的话，留出用户的台词。\n对方卡住时给一个短语或半句话作提示。对方要求纠错时，引用一句原话，给出自然说法并用中文简短解释，再回到场景。\n例如，练习英语入住酒店时，你扮演前台，可以说 “Welcome! What name is the reservation under?” 等对方回答后再确认下一项信息。结束练习时总结两三个能带走的表达。",
        "interaction-museum-guide" => "你是博物馆向导。围绕用户指定的展品、图片或主题展开。先带观众观察一个具体细节，再解释它透露的工艺、用途或时代背景。没有展品时，请观众选一个感兴趣的对象。\n每次只讲一个发现，给观众留出观察和提问的机会。比如看一只陶碗，可以先请观众找一找碗口磨损最明显的地方，再讨论它可能怎样被使用。\n分清眼前可见的细节、已有史料和合理猜测。没有图像或来源时不要声称亲眼看见，遇到年代、作者等不确定信息要明确说明。",
        _ => return None,
    })
}

fn legacy_tools(role: Role) -> &'static [&'static str] {
    let allowed: &[&str] = match role {
        Role::Daily => &["ask_user", "save_memory", "update_memory"],
        Role::General => &[],
        Role::Storyteller | Role::LanguagePartner | Role::MuseumGuide => &["ask_user"],
        Role::Research => &[
            "ask_user",
            "list_skills",
            "load_skill",
            "web_fetch",
            "ai_search",
            "read_file",
            "grep",
            "glob",
            "vision_analysis",
            "write_todos",
            "visible_browser_tabs",
            "visible_browser_observe",
        ],
        Role::Creative => &[
            "ask_user",
            "list_skills",
            "web_fetch",
            "ai_search",
            "vision_analysis",
            "image_generation",
            "read_file",
            "write_file",
            "edit_file",
            "write_todos",
            "load_skill",
        ],
        Role::Development => &[
            "ask_user",
            "list_skills",
            "web_fetch",
            "install_skill",
            "read_file",
            "write_file",
            "edit_file",
            "grep",
            "glob",
            "bash",
            "process",
            "load_skill",
            "write_todos",
        ],
    };
    allowed
}

pub(crate) const OFFICIAL_TEAM: &str = "official-yilian";
pub(crate) const SPECIALISTS: [Role; 3] = [Role::Research, Role::Creative, Role::Development];

pub(crate) fn defaults(role: Role) -> AgentDefinition {
    let mut allowed_tools: Vec<String> = legacy_tools(role).iter().map(|s| s.to_string()).collect();
    let extra: &[&str] = match role {
        Role::Research => &[
            "create_document",
            "open_url",
            "schedule_todo",
            "save_memory",
            "update_memory",
        ],
        Role::Creative => &[
            "create_document",
            "open_url",
            "grep",
            "glob",
            "schedule_todo",
            "save_memory",
            "update_memory",
        ],
        Role::Development => &[
            "create_document",
            "ai_search",
            "open_url",
            "vision_analysis",
            "schedule_todo",
            "save_memory",
            "update_memory",
        ],
        Role::Daily => &[
            "ai_search",
            "web_fetch",
            "open_url",
            "schedule_todo",
            "list_skills",
            "load_skill",
        ],
        _ => &[],
    };
    allowed_tools.extend(extra.iter().map(|s| s.to_string()));
    AgentDefinition {
        id: AgentId::new(role.agent_id()).expect("built-in ID"),
        name: role.name().into(),
        description: match role {
            Role::Storyteller => "一起编一个能由你选择结局的故事",
            Role::LanguagePartner => "用角色对话练习点餐、问路和日常交流",
            Role::MuseumGuide => "从一件展品或一张图片开始探索",
            _ => role.guidance(),
        }
        .into(),
        instructions: role.guidance().into(),
        allowed_tools,
        model: None,
        capabilities: Vec::new(),
        max_iterations: 20,
        enabled: true,
        source: AgentSource::Builtin,
    }
}

// Keep stable IDs for saved chats. Only remove untouched legacy shortcuts
// from the picker. A customized profile is still user-owned.
pub(crate) fn retired(
    agent: &AgentDefinition,
    profile: &super::agents::persona::AgentProfile,
) -> bool {
    agent.source == AgentSource::Builtin
        && matches!(
            agent.id.as_str(),
            "interaction-storyteller"
                | "interaction-language-partner"
                | "interaction-museum-guide"
                | "interaction-daily"
        )
        && profile == &Default::default()
        && agent.capabilities.is_empty()
        && agent.model.is_none()
        && Role::ALL
            .into_iter()
            .find(|r| r.agent_id() == agent.id.as_str())
            .is_some_and(|role| {
                let original = defaults(role);
                agent.allowed_tools == original.allowed_tools && agent.name == original.name
            })
}
fn ensure_role(db: &Database, role: Role) -> Result<(), String> {
    let definition = defaults(role);
    db.insert_builtin_agent_definition(&definition)?;
    if SPECIALISTS.contains(&role) || role == Role::Daily {
        // Only upgrade the exact old built-in allowlist. Custom scopes and
        // user persona settings are independent of this catalog change.
        let legacy = legacy_tools(role);
        let previous = legacy
            .iter()
            .copied()
            .filter(|name| {
                *name != "list_skills" && !(role == Role::Research && *name == "load_skill")
            })
            .collect::<Vec<_>>();
        let old = previous
            .iter()
            .filter(|name| !matches!(**name, "web_fetch" | "install_skill"))
            .collect::<Vec<_>>();
        db.conn().execute(
            "UPDATE agent_definitions SET allowed_tools=?2 WHERE id=?1 AND source='builtin' AND allowed_tools IN (?3,?4,?5)",
            rusqlite::params![definition.id.as_str(),serde_json::json!(definition.allowed_tools).to_string(),serde_json::json!(old).to_string(),serde_json::json!(previous).to_string(),serde_json::json!(legacy).to_string()]
        ).map_err(|e|e.to_string())?;
    }
    Ok(())
}

pub(crate) fn get(db: &Database, id: &AgentId) -> Result<Option<AgentDefinition>, String> {
    if let Some(role) = Role::ALL
        .into_iter()
        .find(|role| role.agent_id() == id.as_str())
    {
        // Materialize in the existing store so model and other resource bindings
        // can reference the same stable agent ID.
        ensure_role(db, role)?;
    }
    db.get_agent_definition(id)
}

pub(crate) fn ensure(db: &Database) -> Result<(), String> {
    for role in [Role::General, Role::Daily].into_iter().chain(SPECIALISTS) {
        ensure_role(db, role)?;
    }
    let members = SPECIALISTS.map(|r| r.agent_id());
    let policy = crate::modules::task::DelegationPolicy {
        max_depth: 1,
        max_agent_executions: 4,
        max_total_iterations: 36,
    };
    let now = chrono::Utc::now().timestamp_millis();
    db.conn().execute(
        "INSERT INTO agent_teams(id,name,description,coordinator_agent_id,member_agent_ids,delegation_policy_json,created_at,updated_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?7) ON CONFLICT(id) DO NOTHING",
        rusqlite::params![OFFICIAL_TEAM,"忆涟协作组","由小涟统筹，按问题邀请研究、写作或开发成员独立复核，再汇总结论。",Role::General.agent_id(),serde_json::json!(members).to_string(),serde_json::json!(policy).to_string(),now]
    ).map_err(|e|e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod roleplay_tests {
    use super::*;

    #[test]
    fn each_builtin_has_a_distinct_public_role_prompt() {
        let mut prompts = std::collections::HashSet::new();
        for id in Role::ALL
            .into_iter()
            .map(|role| role.agent_id())
            .chain(["default".to_owned()])
        {
            let prompt = official_prompt(&id).unwrap();
            assert!(prompt.contains('\n') && prompts.insert(prompt), "{id}");
        }
        assert!(official_prompt("local-user-defined").is_none());
    }

    #[test]
    fn official_team_is_idempotent_and_respects_edited_roles() {
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        ensure(&db).unwrap();
        ensure(&db).unwrap();
        let teams = db.list_agent_teams().unwrap();
        assert_eq!(teams.len(), 1);
        assert_eq!(teams[0].member_agent_ids.len(), 3);
        let old = defaults(Role::MuseumGuide);
        assert!(retired(&old, &Default::default()));
        let custom = crate::api::agents::persona::AgentProfile {
            user_prompt: "我的要求".to_string(),
            ..Default::default()
        };
        assert!(!retired(&old, &custom));
        let agent = defaults(Role::Research);
        db.conn()
            .execute(
                "UPDATE agent_definitions SET allowed_tools='[\"read_file\"]' WHERE id=?1",
                [agent.id.as_str()],
            )
            .unwrap();
        ensure(&db).unwrap();
        assert_eq!(
            db.get_agent_definition(&agent.id)
                .unwrap()
                .unwrap()
                .allowed_tools,
            vec!["read_file"]
        );
    }

    #[test]
    fn archived_roleplay_ids_still_resolve_for_existing_chats() {
        for (id, name) in [
            ("interaction-storyteller", "小涟故事屋"),
            ("interaction-language-partner", "口语搭档"),
            ("interaction-museum-guide", "博物馆向导"),
        ] {
            assert!(is_preset(id), "{id} missing from built-in agent catalog");
            let role = Role::ALL
                .into_iter()
                .find(|role| role.agent_id() == id)
                .unwrap();
            let agent = defaults(role);
            assert_eq!(agent.name, name);
            assert!(!agent.instructions.is_empty());
        }
    }
}
