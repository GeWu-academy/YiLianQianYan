use super::workflow::select;
use crate::{
    db::{conversation_modes::WorkspaceMode, Database},
    interaction::chat_understanding::understand,
};

#[test]
fn current_annotation_answers_exclude_old_replies_and_keep_the_source() {
    use crate::integrations::llm::types::ChatMessage;
    let answer = |s: &str| ChatMessage {
        role: "assistant".into(),
        ..ChatMessage::user(s)
    };
    let mut history = vec![
        ChatMessage::user("这道题怎么解"),
        answer("每分钟注入三升水"),
        ChatMessage::user("刚才同步的注释是什么？"),
        answer("上次答复中的旧笔记"),
        ChatMessage::user("再举个例子"),
        answer("根据旧笔记，在三分钟时…"),
        ChatMessage::user("后天的英语作业"),
        answer("单词填空"),
    ];
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for text in [
            "刚才同步的注释是什么？用一句话说明符号的含义、单位和复习暗号。",
            "按这条注释举个新例子，代入 6 个时间单位算一下结果，并带上复习暗号。",
            "现在「k」的注释用哪个复习暗号？请只回答当前版本的暗号。",
            "现在「k」的注释还在同步吗？只看当前有效的同步注释，没有就说没有，不要从旧答复里猜。",
        ] {
            let mut route = understand(text, None, false, false, mode);
            assert!(
                super::grounding::annotation_question(&mut route, text, &history),
                "{route:?}"
            );
        }
        for text in [
            "把我的注释导出为文件",
            "帮我给代码添加注释",
            "把我的注释保存到页面",
            "谢谢",
        ] {
            let mut route = understand(text, None, false, false, mode);
            assert!(
                !super::grounding::annotation_question(&mut route, text, &history),
                "{text}"
            );
        }
    }
    super::grounding::project_note_history(&mut history);
    assert_eq!(history[1].content.as_deref(), Some("每分钟注入三升水"));
    assert_eq!(history[7].content.as_deref(), Some("单词填空"));
    assert!(!serde_json::to_string(&history).unwrap().contains("旧笔记"));
}

#[test]
fn the_same_teaching_question_gets_only_the_lesson_tool_across_modes() {
    let temp = std::env::temp_dir().join(format!("yilian-teaching-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&temp).unwrap();
    let server = crate::AppServer::new(&temp.join("app.db"), temp.to_str().unwrap()).unwrap();
    let id = server.db.create_conversation("lesson").unwrap().id;
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for text in [
            "机器学习有哪些回归，详细的讲解下呢",
            "详细讲解一下等差数列",
            "杠杆原理，详细讲解",
        ] {
            let mut r = understand(text, None, false, false, mode);
            super::lessons::plan(&server, &id, text, &[], &mut r).expect(text);
            assert_eq!(r.tool_set().unwrap().tools, ["create_document"]);
            assert_eq!(
                select(&server.db, &r, text, None, None).id,
                "interactive-lesson"
            );
        }
        for text in [
            "只用文字详细讲解回归",
            "详细解释一下文件 sample.txt",
            "用一句话解释什么是线性回归",
            "明天给我添加待办",
            "不要生成网页，只讲讲回归原理",
        ] {
            let mut r = understand(text, None, false, false, mode);
            assert!(
                super::lessons::plan(&server, &id, text, &[], &mut r).is_none(),
                "{text}"
            );
        }
    }
    drop(server);
    let _ = std::fs::remove_dir_all(temp);
}

#[test]
fn instructional_turns_and_answer_only_questions_do_not_pull_in_the_work_registry() {
    use super::workflow::{plan_response, style};
    use crate::interaction::chat_understanding::Scope;
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for text in [
            "机器学习有哪些回归，详细的讲解下呢",
            "这个地方太简略了，展开讲讲",
            "用一个例子一步步讲清楚",
        ] {
            let mut route = understand(text, None, false, false, mode);
            plan_response(&mut route, text, false);
            assert!(route.reasons.contains(&"explanation"), "{route:?}");
            assert_eq!(route.scope, Scope::Conversation);
            assert!(style(text).unwrap().contains("例子"));
        }
        for text in [
            "读一下 notes.md 并详细解释",
            "联网查询最新公告并详细说明",
            "详细讲解并生成 Word 文档",
            "打开计算器",
        ] {
            let mut route = understand(text, None, false, false, mode);
            plan_response(&mut route, text, false);
            assert!(!route.reasons.contains(&"explanation"), "{route:?}");
        }
        let decline = "不要打开浏览器，只解释浏览器有什么用。";
        let mut route = understand(decline, None, false, false, mode);
        plan_response(&mut route, decline, false);
        assert_eq!(route.scope, Scope::Conversation);
        let ask = "先问我想选早上还是下午，等我回答后再安排。";
        let mut route = understand(ask, None, false, false, mode);
        plan_response(&mut route, ask, true);
        assert_eq!(route.scope, Scope::Conversation);
    }
    assert!(style("不要详细讲解，给我一句话").is_none());
    assert!(style("早上好").is_none());
}

#[test]
fn lesson_outline_respects_format_and_time_dependent_questions() {
    use super::workflow::{project_lesson, style};
    use crate::integrations::llm::types::ChatMessage;
    for (prompt, want) in [
        ("详细讲解模型过拟合", true),
        ("按以下格式详细讲解电磁感应", false),
        ("今天的天气请详细解释", false),
        ("压缩成一句话", false),
    ] {
        let mut messages = vec![
            ChatMessage::system(style("详细讲解").unwrap()),
            ChatMessage::user(prompt),
        ];
        assert_eq!(project_lesson(&mut messages), want);
        assert_eq!(
            messages[1].content.as_deref().unwrap().contains("逐步推演"),
            want
        );
    }
}

#[test]
fn explicit_workspace_content_is_bound_only_for_one_new_file() {
    use super::workflow::literal_file;
    let root = std::env::temp_dir().join(format!("yilian-literal-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.as_path();
    assert_eq!(
        literal_file("请在工作区新建 notes.txt，文件内容只写 SAMPLE", path).unwrap()["content"],
        "SAMPLE"
    );
    assert_eq!(
        literal_file("创建 daily.md，内容为「早起读书」", path).unwrap()["path"],
        "daily.md"
    );
    std::fs::write(path.join("notes.txt"), "kept").unwrap();
    for text in [
        "创建 notes.txt，内容为 NEW",
        "创建 ../outside.txt，内容为 AB",
        "创建 daily.md，内容为一份详细说明",
        "不要创建 abc.txt，内容为 ABC",
        "新建 abc.txt，内容为 ABC，再发给张三",
    ] {
        assert!(literal_file(text, path).is_none(), "{text}");
    }
    std::fs::remove_file(path.join("notes.txt")).unwrap();
    std::fs::remove_dir(path).unwrap();
}

#[test]
fn workflow_resume_uses_only_the_selected_template_revision() {
    use crate::execution::context_manifest::ContextManifest;
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let route = understand("生成文档", None, false, false, WorkspaceMode::Auto);
    let selection = select(&db, &route, "生成文档", Some("doc-generate"), None);
    let mut manifest = ContextManifest::default();
    selection.record(&mut manifest);
    let mut prompt = String::new();
    let mut saved = ContextManifest::default();
    super::workflow::restore(&db, &manifest, &mut prompt, &mut saved).unwrap();
    assert!(prompt.contains("文档交付"));
    assert_eq!(saved.entries, manifest.entries);
    db.conn().execute("UPDATE workflows SET updated_at=updated_at+1,system_prompt_extra='CHANGED' WHERE id='doc-generate'",[]).unwrap();
    let mut prompt = String::new();
    super::workflow::restore(&db, &manifest, &mut prompt, &mut ContextManifest::default()).unwrap();
    assert!(!prompt.contains("CHANGED"));
}

#[test]
fn selects_a_new_template_per_message_instead_of_replaying_the_active_one() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    db.set_active_workflow_id("research").unwrap();
    for (text, mode, expected) in [
        ("你好", WorkspaceMode::Auto, "react-default"),
        ("请做一次深度研究", WorkspaceMode::Work, "research"),
        ("帮我生成接口文档", WorkspaceMode::Work, "doc-generate"),
        ("请审查这段代码", WorkspaceMode::Work, "code-review"),
        ("讨论代码审查", WorkspaceMode::Chat, "react-default"),
        ("下一步呢", WorkspaceMode::Auto, "react-default"),
    ] {
        let route = understand(text, None, false, false, mode);
        let sel = select(&db, &route, text, None, None);
        assert_eq!(sel.id, expected, "{text}");
        assert_eq!(sel.source, "auto");
        let mut prompt = String::new();
        sel.append_prompt(&mut prompt);
        assert_eq!(prompt.is_empty(), expected == "react-default");
    }
    let route = understand("分析资料", None, false, false, WorkspaceMode::Work);
    let chosen = select(&db, &route, "分析资料", Some("research"), None);
    assert_eq!(chosen.id, "research");
    assert_eq!(chosen.source, "manual");
    for wf in db.list_workflows().unwrap() {
        for (name, expected) in [
            ("schedule_todo", "agenda"),
            ("ask_user", "question"),
            ("update_memory", "memory"),
            ("save_memory", "memory"),
            ("ai_search", "web-search"),
        ] {
            let result = select(&db, &route, "输入", Some(&wf.id), Some(name));
            assert_eq!(result.id, expected);
            let mut prompt = String::new();
            result.append_prompt(&mut prompt);
            assert!(prompt.is_empty());
        }
    }
}
