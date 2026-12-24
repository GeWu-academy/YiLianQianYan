//! Exercise the ordinary chat pipeline, including role selection and restoration.
use super::*;
use crate::db::conversation_modes::WorkspaceMode;
use crate::interaction::chat_understanding::understand;
use std::collections::BTreeSet;

async fn prepare(
    server: &Arc<AppServer>,
    text: &str,
    mode: WorkspaceMode,
    selected: Option<&str>,
) -> runtime::ChatRuntime {
    let id = server.db.create_conversation("工具范围回归").unwrap().id;
    let mut route = understand(text, None, false, false, mode);
    skill_routing::plan(server, &id, &mut route, mode, text, None).unwrap();
    let role = selected
        .map(str::to_owned)
        .unwrap_or_else(|| route.role(mode).agent_id());
    let mut rt =
        runtime::prepare_for_turn(server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    understanding::apply(&mut rt, &route, text, None, &[]);
    rt
}

fn offered(runtime: &runtime::ChatRuntime) -> BTreeSet<String> {
    runtime
        .tools
        .to_openai_tools()
        .iter()
        .map(|d| d["function"]["name"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn evidence_choice_survives_restore_without_a_catalog_or_freshness_word() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let id = server.db.create_conversation("公开依据").unwrap().id;
    let mode = WorkspaceMode::Auto;
    let text = "Does the exemption extend to a dependent?";
    let prior = "We were discussing the Indigo convention.";
    let mut route = understand(text, Some(prior), false, false, mode);
    assert!(route.tool_set().is_none());
    understanding::enable_fact_check(&mut route, text, Some(prior));
    let role = route.role(mode).agent_id();
    let mut rt =
        runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    understanding::apply(&mut rt, &route, text, Some(prior), &[]);
    let names = offered(&rt);
    assert!(
        names.contains("ai_search") && names.contains("web_fetch"),
        "{names:?} {route:?}"
    );
    assert!(!names.contains("write_file") && !names.contains("save_memory"));
    let entry = understanding::route_entry(&rt.context_manifest).unwrap();
    let mut restored =
        runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    understanding::restore(&mut restored, entry).unwrap();
    assert_eq!(names, offered(&restored));
    for (current, history) in [
        (text, "不要联网，只看提供的内容"),
        ("只根据附件回答", prior),
    ] {
        let mut route = understand(current, Some(history), false, false, mode);
        understanding::enable_fact_check(&mut route, current, Some(history));
        assert!(!route.reasons.contains(&"evidence_choice"));
    }
}

#[tokio::test]
async fn automatic_catalog_followup_exposes_search_without_writes() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let id = server.db.create_conversation("检索回归").unwrap().id;
    let mode = WorkspaceMode::Auto;
    let prior = "远山有哪些产品";
    let text = "最近的那几款呢";
    let route = understand(text, Some(prior), false, false, mode);
    let role = route.role(mode).agent_id();
    let mut rt =
        runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    understanding::apply(&mut rt, &route, text, Some(prior), &[]);
    let names = offered(&rt);
    assert!(
        names.contains("ai_search") && names.contains("web_fetch"),
        "{names:?}"
    );
    assert!(!names.contains("write_file") && !names.contains("save_memory"));
}

#[tokio::test]
async fn image_memory_survives_scope_questions_without_enabling_unrelated_tools() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let db = &server.db;
    let c = db.create_conversation("图片记忆").unwrap().id;
    db.conn().execute("INSERT INTO resources(id,source,name,mime_type,size,hash,storage_path,metadata_json,created_at,updated_at) VALUES('img','upload','image.png','image/png',12,'testhash','unused','{}',1,1)",[]).unwrap();
    db.bind_resources(
        &crate::db::ResourceTarget::Conversation {
            conversation_id: c.clone(),
        },
        &["img".into()],
    )
    .unwrap();
    let text = "你把这些东西记下来";
    let ids = vec!["img".to_owned()];
    let mut route = understand(text, None, true, false, WorkspaceMode::Auto);
    let input = images::resolve(db, &c, &ids, None, text, Some(&mut route))
        .unwrap()
        .unwrap();
    assert_eq!(input.first_call(text).unwrap().0, "vision_analysis");
    let role = route.role(WorkspaceMode::Auto).agent_id();
    let mut rt = runtime::prepare_for_turn(&server, None, None, None, Some(&role), Some(&route))
        .await
        .unwrap();
    understanding::apply(&mut rt, &route, text, None, &ids);
    let names = offered(&rt);
    assert!(
        names.contains("save_memory")
            && names.contains("vision_analysis")
            && names.contains("ask_user"),
        "{names:?}"
    );
    assert!(!names.contains("bash") && !names.contains("write_file"));
    let entry = understanding::route_entry(&rt.context_manifest)
        .unwrap()
        .clone();
    assert_eq!(entry.version.as_deref(), Some("joint/v1/vision+memory"));
    let mut resumed = runtime::prepare_for_turn(&server, None, None, None, Some(&role), None)
        .await
        .unwrap();
    understanding::restore(&mut resumed, &entry).unwrap();
    assert_eq!(offered(&resumed), names);
}

#[tokio::test]
async fn joint_registry_restores_the_same_obligations_and_never_overrides_a_selected_role() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    for (text, required) in [
        (
            "读取 source.txt，并记住其中的偏好",
            vec!["read_file", "save_memory"],
        ),
        (
            "读取清单 plan.csv，再添加待办明天提交草案",
            vec!["read_file", "schedule_todo"],
        ),
        (
            "联网搜索公开资料，写入 notes.md",
            vec!["ai_search", "write_file"],
        ),
        (
            "读取附件原文 report.md，然后生成 Word 文档",
            vec!["read_file", "create_document"],
        ),
    ] {
        let mode = WorkspaceMode::Auto;
        let mut route = understand(text, None, false, false, mode);
        assert!(
            composition::compose(&mut route, text, None, false),
            "{text}"
        );
        let id = server.db.create_conversation("多能力恢复").unwrap().id;
        let role = route.role(mode).agent_id();
        let mut rt =
            runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
                .await
                .unwrap();
        understanding::apply(&mut rt, &route, text, None, &[]);
        let names = offered(&rt);
        for tool in required {
            assert!(names.contains(tool), "{text} {tool} {names:?}");
        }
        assert!(!names.contains("software_wechat_send") && !names.contains("bash"));
        let mut entry = understanding::route_entry(&rt.context_manifest)
            .unwrap()
            .clone();
        let mut limited = runtime::prepare_for_turn(
            &server,
            Some(&id),
            None,
            None,
            Some("interaction-daily"),
            Some(&route),
        )
        .await
        .unwrap();
        understanding::restore(&mut limited, &entry).unwrap();
        assert!(!offered(&limited).contains("write_file"));
        assert_eq!(rt.tools.requirements, limited.tools.requirements);
        entry.version = Some("joint/v1/vision+unknown".into());
        assert!(understanding::restore(&mut limited, &entry).is_err());
    }
}

#[tokio::test]
async fn deferred_catalog_tracks_role_permissions_and_read_only_constraints() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let id = server.db.create_conversation("按需能力").unwrap().id;
    let text = "将内容写入 output.txt";
    let route = understand(text, None, false, false, WorkspaceMode::Work);
    let role = route.role(WorkspaceMode::Work).agent_id();
    let mut rt =
        runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    let selected = rt.tools.clone();
    understanding::apply(&mut rt, &route, text, None, &[]);
    understanding::enable_discovery(&mut rt, &selected, &route, false);
    assert!(rt.tools.discoverable.contains("create_document"));
    assert!(!offered(&rt).contains("create_document"));
    assert!(!rt.tools.discoverable.contains("bash"));
    let entry = understanding::route_entry(&rt.context_manifest).unwrap();
    let mut restricted = runtime::prepare_for_turn(
        &server,
        Some(&id),
        None,
        None,
        Some("interaction-daily"),
        Some(&route),
    )
    .await
    .unwrap();
    let authorized = restricted.tools.clone();
    understanding::restore(&mut restricted, entry).unwrap();
    understanding::restore_discovery(&mut restricted, &authorized, &rt.context_manifest);
    assert!(!restricted.tools.discoverable.contains("create_document"));
    assert!(!restricted.tools.discoverable.contains("write_file"));
    let text = "只读，读取 output.txt，不要联网";
    let route = understand(text, None, false, false, WorkspaceMode::Auto);
    let mut read =
        runtime::prepare_for_turn(&server, Some(&id), None, None, Some(&role), Some(&route))
            .await
            .unwrap();
    let available = read.tools.clone();
    understanding::apply(&mut read, &route, text, None, &[]);
    understanding::enable_discovery(&mut read, &available, &route, false);
    for forbidden in [
        "ai_search",
        "web_fetch",
        "save_memory",
        "write_file",
        "edit_file",
        "create_document",
        "vision_analysis",
        "bash",
    ] {
        assert!(!read.tools.discoverable.contains(forbidden), "{forbidden}");
    }
}

#[tokio::test]
async fn official_outputs_reach_the_scoped_registry() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for (text, required) in [
            ("生成一份 Word 文档", vec!["create_document"]),
            ("制作一个交互式网页", vec!["create_document"]),
            ("在B站搜索并播放一个钢琴视频", vec!["ai_search", "open_url"]),
        ] {
            let conversation = server.db.create_conversation("附件").unwrap().id;
            let route = understand(text, None, false, false, mode);
            let mut rt = runtime::prepare_for_turn(
                &server,
                Some(&conversation),
                None,
                None,
                Some(&route.role(mode).agent_id()),
                Some(&route),
            )
            .await
            .unwrap();
            understanding::apply(&mut rt, &route, text, None, &[]);
            let names = offered(&rt);
            for name in required {
                assert!(names.contains(name), "{text} {names:?}");
            }
            assert!(!names.contains("bash"));
        }
    }
}

#[tokio::test]
async fn task_tools_survive_preset_filtering_and_restoration_in_both_modes() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for (text, expected) in [
            ("读一下 README.md", "read_file"),
            ("列出工作区所有 .md 文件", "glob"),
            ("查找工作区里包含 sample 的文件", "grep"),
            ("新建 note.txt，内容是你好", "write_file"),
            ("把 note.txt 中的 A 替换成 B", "edit_file"),
            ("帮我截图", "screenshot"),
            ("打开 Windows 计算器", "open_application"),
            (
                "打开 GitHub 网页 https://github.com/example/demo/README.md",
                "open_url",
            ),
            ("只预览 https://example.org", "open_url"),
            ("提取 https://example.org 的标题", "web_fetch"),
            ("上网查一下天气", "ai_search"),
            ("列出已安装的技能", "list_skills"),
            ("列出可用技能", "list_skills"),
            ("写一个 Python 脚本并运行测试", "bash"),
            ("记录本轮任务进度清单", "write_todos"),
            ("播放第一个视频", "open_url"),
            ("读取网页并保存到 notes.md", "write_file"),
        ] {
            let rt = prepare(&server, text, mode, None).await;
            let names = offered(&rt);
            assert!(names.contains(expected), "{mode:?} {text} {names:?}");
            if !text.contains("播放") && !text.contains("保存到") {
                assert!(
                    !names.contains("visible_browser_tabs"),
                    "{mode:?} {text} {names:?}"
                );
            }
            assert!(!names.contains("install_skill"));
            let route = understanding::route_entry(&rt.context_manifest)
                .unwrap()
                .clone();
            let mut restored =
                runtime::prepare_for_turn(&server, None, None, None, rt.agent_id.as_deref(), None)
                    .await
                    .unwrap();
            understanding::restore(&mut restored, &route).unwrap();
            assert_eq!(offered(&restored), names, "{text} after resume");
        }
        let restricted = prepare(
            &server,
            "打开 Windows 计算器",
            mode,
            Some("interaction-daily"),
        )
        .await;
        assert!(restricted.catalog.contains("open_application"));
        assert!(!offered(&restricted).contains("open_application"));
        let narrowed = prepare(&server, "读取 note.txt", mode, None).await;
        let mut route = understanding::route_entry(&narrowed.context_manifest)
            .unwrap()
            .clone();
        route.source_id = "read".to_owned();
        let mut fresh = runtime::prepare_for_turn(&server, None, None, None, None, None)
            .await
            .unwrap();
        understanding::restore(&mut fresh, &route).unwrap();
        assert_eq!(offered(&fresh), offered(&narrowed));
    }
}
