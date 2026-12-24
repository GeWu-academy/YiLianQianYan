use super::*;

#[test]
fn current_catalog_questions_inherit_only_the_public_topic() {
    for (first, follow, topic) in [
        (
            "米哈游的哪些游戏属于单机还是网游呢",
            "最新的那几款呢",
            "米哈游",
        ),
        ("北湖出版有哪些图书？", "那最近的几本呢", "北湖出版"),
        ("青山牌有哪些车型", "最新的呢", "青山牌"),
    ] {
        for (text, prior) in [(first, None), (follow, Some(first))] {
            let r = understand(text, prior, false, false, WorkspaceMode::Auto);
            assert_eq!(
                r.tool_set().map(|s| s.reason),
                Some("web_search"),
                "{text} {:?}",
                r.reasons
            );
            let plan =
                public_lookup::detect(text, prior, chrono::Local::now().date_naive()).unwrap();
            let q = plan.query(0).unwrap();
            assert!(q.contains(topic) && !q.contains(first), "{q}");
            assert_ne!(plan.query(1), Some(q));
            assert!(plan.query(2).is_none());
        }
    }
    for prior in [
        "我的内部项目有哪些",
        "不要联网，青山牌有哪些车型",
        "上次提到的附件",
        "客户的游戏账号",
        "请查文件 C:\\notes.txt",
    ] {
        assert!(
            public_lookup::detect("最新的呢", Some(prior), chrono::Local::now().date_naive())
                .is_none()
        );
    }
}

#[test]
fn focused_routes_cover_composed_requests_and_short_references_in_both_modes() {
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for (text, previous, reason, required, excluded) in [
            ("在工作区生成 monitor.py。让它每隔30秒往 heartbeat.txt 写入一行本地时间戳，共4次，结束后输出 DONE。使用 bash 单独运行 python monitor.py，把 timeout_ms 设为 170000，最后回读文件并核对行数。",None,"code_run","bash","open_application"),
            ("读取 result.csv 和 stats.json，在工作区创建并运行 verify.py，用 Decimal 核对这两个文件的地区和金额一致，并断言总金额是146.65，成功时打印 PASS。不要改动数据文件。",None,"code_run","write_file","open_application"),
            ("我需要 orders.csv 中 status=paid 且 amount>=10 的各地区订单统计，按 region 分组统计订单数、总金额和平均金额，按 total 降序生成 report.csv，表头为 region,count,total,average，平均值保留两位小数。",None,"file_write","write_file","bash"),
            ("工作区里有个求和函数算错了，帮我修好，让所有测试都通过，原来的断言要保留。",None,"code_run","glob","open_application"),
            ("在工作区每隔10秒记录一行时间到 ticks.txt，持续3次后结束",None,"code_run","bash","schedule_todo"),
            ("读取 orders.csv，另存为 totals.csv，别改动原文件",None,"file_write","write_file","bash"),

            (
                "尝试去pixiv下载一张图给我，随便哪个都行",
                None,
                "image_download",
                "download_image",
                "keyboard",
            ),
            (
                "继续播放当前网页视频",
                None,
                "web_control",
                "open_url",
                "open_application",
            ),
            (
                "截取当前桌面并分析截图",
                None,
                "desktop_capture",
                "screenshot",
                "keyboard",
            ),
            (
                "先截屏，再识别截图里的文字",
                None,
                "desktop_capture",
                "vision_analysis",
                "open_url",
            ),
            (
                "查询成都今天的天气，并导出为 Word",
                None,
                "create_document",
                "ai_search",
                "bash",
            ),
            (
                "把它整理为 Word",
                Some("读一下 notes.md"),
                "create_document",
                "create_document",
                "open_url",
            ),
            (
                "请把刚才的结果做成交互页面",
                Some("查询成都的天气"),
                "create_document",
                "create_document",
                "bash",
            ),
            (
                "在末尾再加一行完成",
                Some("请读取 notes.md"),
                "file_edit",
                "edit_file",
                "open_url",
            ),
            (
                "把它保存为 report.md",
                Some("打开 https://example.com/page"),
                "file_write",
                "write_file",
                "visible_browser_tabs",
            ),
            (
                "查看 https://example.org 和 notes.md 的内容",
                None,
                "file_web_read",
                "web_fetch",
                "write_file",
            ),
            (
                "查询成都今天的天气，并保存到 result.md",
                None,
                "file_web_write",
                "write_file",
                "bash",
            ),
            (
                "读一下 notes.md，先问我是否确认，等我回答后再把它导出为 Word",
                None,
                "create_document",
                "read_file",
                "bash",
            ),
            (
                "提取 https://example.org/guide.md 中的日期，写到 meeting.txt",
                None,
                "file_web_write",
                "web_fetch",
                "open_application",
            ),
            (
                "预览第一个来源",
                Some("请上网查一下最新天气"),
                "web_preview",
                "open_url",
                "bash",
            ),
            (
                "读一下 notes.md，再把它改成条目列表",
                None,
                "file_edit",
                "edit_file",
                "open_url",
            ),
            (
                "请读取 https://example.org，等我确认后把它整理为 Word",
                None,
                "create_document",
                "create_document",
                "write_file",
            ),
            (
                "查一下成都天气，保存到本地文件 result.md",
                None,
                "file_web_write",
                "ai_search",
                "bash",
            ),
            (
                "查一下天气并保存为 result.md",
                None,
                "file_web_write",
                "ai_search",
                "bash",
            ),
            (
                "查天气并存到 weather.md",
                None,
                "file_web_write",
                "ai_search",
                "bash",
            ),
            (
                "搜索官网的资料并保存到 result.md",
                None,
                "file_web_write",
                "ai_search",
                "bash",
            ),
            (
                "读取本地笔记 notes.md，联网查询最新数据并对比",
                None,
                "file_web_read",
                "web_fetch",
                "write_file",
            ),
            (
                "把总结写进这个文件",
                Some("打开 https://example.org/page"),
                "file_write",
                "write_file",
                "open_url",
            ),
        ] {
            let route = understand(text, previous, false, false, mode);
            let set = route
                .tool_set()
                .unwrap_or_else(|| panic!("{text}: {:?}", route.reasons));
            assert_eq!(set.reason, reason, "{text}");
            assert!(
                set.tools.contains(&required) && !set.tools.contains(&excluded),
                "{text}"
            );
            assert_eq!(tool_sets::by_version(set.version).unwrap().reason, reason);
        }
    }
}

#[test]
fn followup_targets_do_not_leak_from_a_different_topic() {
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for (text, previous, expected) in [
            (
                "继续读取 example.md",
                "打开 https://example.org",
                "file_read",
            ),
            (
                "继续读取 https://example.org",
                "看一下 notes.md",
                "web_read",
            ),
            (
                "继续滚动",
                "打开 github.com/example/README.md 的网页",
                "web_control",
            ),
            (
                "把它整理为 Word",
                "打开 https://example.org/readme.md",
                "create_document",
            ),
            (
                "只读，查看 notes.md 与 https://example.org 的内容",
                "打开微信",
                "file_web_read",
            ),
        ] {
            let route = understand(text, Some(previous), false, false, mode);
            assert_eq!(
                route.tool_set().map(|s| s.reason),
                Some(expected),
                "{text} {:?}",
                route.reasons
            );
        }
    }
    for text in [
        "不要生成 Word 文档",
        "把英语练习时长改成 10 分钟",
        "给我解释一下如何改写文件",
    ] {
        assert!(
            tool_intent::tool_intent(text, Some("读一下 notes.md")).is_none(),
            "{text}"
        );
    }
    for text in [
        "把它整理为 Word",
        "把它写入 notes.md",
        "打开那个网址",
        "把上次的文章导出为 Word",
    ] {
        let route = understand(text, None, false, false, WorkspaceMode::Auto);
        assert!(
            route.uncertain_reference && route.tool_set().is_none(),
            "{text}"
        );
    }
}

#[test]
fn opening_a_windows_app_is_separate_from_browsing_and_writing() {
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for text in [
            "打开 Windows 计算器",
            "请打开 Windows 计算器，不要修改任何文件",
            "启动计算器",
            "帮我打开一下记事本",
            "打开 Windows 记事本",
            "启动系统自带的画图",
            "打开任务管理器",
            "打开 calc.exe",
            "打开 Windows 自带的计算器",
        ] {
            let result = understand(text, None, false, false, mode);
            assert_eq!(result.scope, Scope::Work, "{text}");
            assert!(result.reasons.contains(&"desktop_launch"), "{text}");
            assert_eq!(result.role(mode), Role::General);
        }
    }
    for text in [
        "怎么打开计算器",
        "不要打开计算器",
        "打开在线计算器",
        "打开计算器，接着访问网页",
        "打开bilibili",
        "打开推特呢",
        "把英语语法示例改成10分钟",
        "只读，打开计算器",
    ] {
        assert!(
            !understand(text, None, false, false, WorkspaceMode::Auto)
                .reasons
                .contains(&"desktop_launch"),
            "{text}"
        );
    }
    assert_eq!(
        understand("打开计算器", None, false, false, WorkspaceMode::Chat).scope,
        Scope::Conversation
    );
}

#[test]
fn inline_page_followups_retain_browser_tools_in_auto_mode() {
    let previous = Some("打开山海放映室网页");
    for text in [
        "播放第一个视频",
        "请帮我在B站播放音乐视频",
        "暂停视频",
        "继续播放",
        "点击第一个链接",
        "在当前网页搜索海边",
    ] {
        let route = understand(text, previous, false, false, WorkspaceMode::Auto);
        assert_eq!(route.scope, Scope::Work, "{text}");
        assert!(route.actions.contains(&Action::Execute));
        assert_eq!(
            understand(text, previous, false, false, WorkspaceMode::Chat).scope,
            Scope::Conversation
        );
    }
    for text in [
        "不要播放视频",
        "视频为什么不能播放",
        "播放不了怎么办",
        "播放失败",
        "如何点击链接",
        "播放视频会收费吗",
    ] {
        assert_ne!(
            understand(text, previous, false, false, WorkspaceMode::Auto).scope,
            Scope::Work,
            "{text}"
        );
    }
}

#[test]
fn repository_skill_install_and_retry_keep_the_work_request() {
    let original = "https://github.com/example/demo\n给你自己安装一个skill";
    for (text, prior) in [
        (original, None),
        ("再次尝试安装下呢", Some(original)),
        ("重试", Some(original)),
        ("把这个 GitHub 技能装到你的工作区", None),
        ("安装这个技能 https://github.com/example/demo", None),
        (
            "请安装这个技能并验证它是否能正常使用。https://example.org/demo.zip",
            None,
        ),
        ("install this skill https://github.com/example/demo", None),
    ] {
        let route = understand(text, prior, false, false, WorkspaceMode::Auto);
        assert_eq!(route.scope, Scope::Work, "{text}");
        assert!(route.reasons.contains(&"skill_install"), "{text}");
    }
    for text in [
        "这个技能怎么安装？",
        "只看仓库，别安装技能",
        "帮我看看这个链接，不要安装 skill",
        "能安装这个技能吗",
        "技能安装失败的原因是什么？",
        "https://github.com/example/install-skill",
    ] {
        let route = understand(text, None, false, false, WorkspaceMode::Auto);
        assert_ne!(route.scope, Scope::Work, "{text}");
    }
    assert_eq!(
        understand(original, None, false, false, WorkspaceMode::Chat).scope,
        Scope::Conversation
    );
    assert_ne!(
        understand(
            "重试",
            Some("先别安装技能"),
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::Work
    );
    assert_eq!(
        understand(
            "抓取 https://example.org/info.md",
            None,
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::Read
    );
    assert_eq!(
        understand(
            "把这个网页的内容写入文件",
            None,
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::Work
    );
}

#[test]
fn evaluates_distinct_conversation_scenarios() {
    let scenarios = [
        ("早安！", None, Exchange::Chat, Scope::Conversation),
        ("我今天很难过", None, Exchange::Chat, Scope::Conversation),
        (
            "帮我查一下本地资料里的研究结论",
            None,
            Exchange::Work,
            Scope::Read,
        ),
        (
            "我很紧张，请把测试报告保存为报告.md",
            None,
            Exchange::Mixed,
            Scope::Work,
        ),
        ("请把它删除", None, Exchange::Work, Scope::Conversation),
        ("请删除文件，先不要删除", None, Exchange::Work, Scope::Read),
        (
            "请把刚才的结论写入报告.md",
            Some("比较测试报告的结果"),
            Exchange::Work,
            Scope::Work,
        ),
        ("如此这般", None, Exchange::Uncertain, Scope::Conversation),
        (
            "write the isolated regression output",
            None,
            Exchange::Work,
            Scope::Work,
        ),
    ];
    for (message, context, exchange, scope) in scenarios {
        let actual = understand(message, context, false, false, WorkspaceMode::Auto);
        assert_eq!(
            (actual.exchange, actual.scope),
            (exchange, scope),
            "{message}"
        );
        assert!(!actual.memory_change, "{message}");
    }
}

#[test]
fn semantic_labels_do_not_change_execution_or_memory_policy() {
    let mut actual = understand(
        "先别改代码，帮我聊聊",
        None,
        false,
        false,
        WorkspaceMode::Work,
    );
    actual.apply_semantic(SemanticLabels {
        exchange: Exchange::Work,
        actions: vec![Action::Execute],
        domains: vec![Domain::Memory],
    });
    assert_eq!(actual.scope, Scope::Read);
    assert!(!actual.memory_change);
}

#[test]
fn wechat_intents_separate_status_drafts_delivery_and_discussion() {
    let scope = |text| understand(text, None, false, false, WorkspaceMode::Auto).scope;
    assert_eq!(scope("你是否可以监管我的微信"), Scope::SoftwareRead);
    let with_context = |s: &str, prev: Option<&str>| {
        understand_with_software(s, prev, false, false, WorkspaceMode::Auto, &["微信".into()]).scope
    };
    assert_eq!(with_context("发一句cs东西", None), Scope::WechatSend);
    assert_eq!(
        with_context("就是当前会话", Some("发一句cs东西")),
        Scope::WechatSend
    );
    assert_ne!(
        with_context("就是当前会话", Some("查看微信最近的消息")),
        Scope::WechatSend
    );
    assert_ne!(
        with_context("就是当前会话", Some("微信不要发一句话")),
        Scope::WechatSend
    );
    assert_ne!(scope("发一句cs东西"), Scope::WechatSend);
    assert_eq!(
        scope("使用忆涟千言的ai去完成测试，以微信为例，尝试给测试联系人发abc这条消息，已获得授权"),
        Scope::WechatSend
    );
    assert_eq!(scope("用微信给小明发送一条消息：你好"), Scope::WechatSend);
    assert_eq!(scope("在微信输入框输入你好，先别发送"), Scope::WechatDraft);
    for s in [
        "微信输入框里是什么？",
        "微信支持发送图片吗？",
        "怎么在微信上发送消息？",
        "仅检查微信，别发送",
        "解释微信发送回执的机制",
        "微信给我发了几条消息",
        "我微信发给他了吗",
        "微信是否已发送",
        "只看微信里发给我的消息，不要操作",
    ] {
        assert!(
            !matches!(scope(s), Scope::WechatDraft | Scope::WechatSend),
            "{s}"
        );
    }
}

#[test]
fn wechat_draft_instruction_permits_only_draft_work() {
    for text in [
        "帮我在微信的 cs一群 把草稿补成 cs2，先别发。",
        "在微信当前群聊输入 cs，不要发送",
        "微信当前群里打个 cs 先别发",
        "在微信的 cs一群 里写个 cs",
    ] {
        let intent = understand(text, None, false, false, WorkspaceMode::Auto);
        assert_eq!(
            serde_json::to_value(intent.scope).unwrap(),
            "wechat_draft",
            "{text}"
        );
        assert_eq!(intent.role(WorkspaceMode::Auto), Role::General);
    }
    for text in [
        "在微信输入 cs，先别执行",
        "不要在微信输入 cs",
        "微信的群聊里怎么输入文字？",
        "请检查微信草稿，先别发送",
        "帮我开发微信输入法",
        "只读微信，看看群里输入了什么",
    ] {
        assert_ne!(
            serde_json::to_value(understand(text, None, false, false, WorkspaceMode::Auto).scope)
                .unwrap(),
            "wechat_draft",
            "{text}"
        );
    }
}

#[test]
fn follows_an_explicit_reference_to_the_wechat_editor() {
    let request = "尝试在对应的输入框中输入文字，例如 cs";
    assert_eq!(
        understand(
            request,
            Some("看看微信当前群聊"),
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::WechatDraft
    );
    assert_ne!(
        understand(
            request,
            Some("看看浏览器页面"),
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::WechatDraft
    );
}

#[test]
fn natural_wechat_draft_followup_reuses_the_previous_editor_only() {
    let previous = Some("帮我在微信的 cs一群 把草稿补成 cs2，先别发。");
    for request in ["改成 cs3，先别发。", "把刚才的草稿换成 cs3", "再加个 2"] {
        assert_eq!(
            understand(request, previous, false, false, WorkspaceMode::Auto).scope,
            Scope::WechatDraft,
            "{request}"
        );
    }
    for request in [
        "把报告改成 PDF",
        "别改草稿",
        "怎么换成 cs3？",
        "改成 cs3 然后发送",
    ] {
        assert_ne!(
            understand(request, previous, false, false, WorkspaceMode::Auto).scope,
            Scope::WechatDraft,
            "{request}"
        );
    }
    assert_ne!(
        understand(
            "改成 cs3",
            Some("微信支付怎么用？"),
            false,
            false,
            WorkspaceMode::Auto
        )
        .scope,
        Scope::WechatDraft
    );
}

#[test]
fn mounted_window_requests_separate_observation_from_action() {
    for (request, scope) in [
        ("看看挂载窗口里有什么", "software_read"),
        ("当前窗口的复选框有没有勾选？", "software_read"),
        ("看看当前窗口输入框里有什么", "software_read"),
        ("把当前窗口输入框改成 cs2，先别保存", "software_control"),
        ("在挂载窗口里勾选自动换行", "software_control"),
        ("只读，看看挂载窗口里的按钮", "software_read"),
    ] {
        let route = understand(request, None, false, false, WorkspaceMode::Auto);
        assert_eq!(
            serde_json::to_value(route.scope).unwrap(),
            scope,
            "{request}"
        );
    }
}

#[test]
fn restrictions_on_sources_do_not_cancel_separate_output_requests() {
    let export = understand(
        "其余条件别改，另存为 variant.csv，不要改动原表",
        None,
        false,
        false,
        WorkspaceMode::Auto,
    );
    assert_eq!(export.scope, Scope::Work);
    assert!(export.reasons.contains(&"preserve_inputs"));
    let request = "不要改动数据文件。请创建并运行 verify.py 核对原始账单";
    let u = understand(request, None, false, false, WorkspaceMode::Auto);
    assert_eq!(u.scope, Scope::Work);
    assert!(u.reasons.contains(&"preserve_inputs"));
    for s in [
        "只读，创建并运行 verify.py，不要改动数据文件",
        "创建并运行 verify.py，不要改动数据文件，不要执行",
        "不要改动数据文件，请读取 a.csv",
        "运行 calc.py，不要改动任何文件",
    ] {
        assert_eq!(
            understand(s, None, false, false, WorkspaceMode::Auto).scope,
            Scope::Read,
            "{s}"
        );
    }
    let no_run = understand(
        "每天提醒我读取工作区记录",
        None,
        false,
        false,
        WorkspaceMode::Auto,
    );
    assert!(!no_run.reasons.contains(&"code_run"));
    let desktop = understand_with_software(
        "在已挂载的计算器算出 2+3，让 Excel 停留在与计算结果同名的工作表。",
        None,
        false,
        false,
        WorkspaceMode::Auto,
        &["计算器".into(), "Excel".into()],
    );
    assert_eq!(desktop.scope, Scope::SoftwareControl);
}

#[test]
fn cooperation_uses_registered_roles_and_preserves_local_authority() {
    let names = vec!["墨池".to_owned(), "风铃".to_owned()];
    let request = "把墨池当前值填到风铃的表单里";
    let classify =
        |text: &str, mode| understand_with_software(text, None, false, false, mode, &names);
    assert_eq!(
        classify(request, WorkspaceMode::Chat).scope,
        Scope::Conversation
    );
    for mode in [WorkspaceMode::Auto, WorkspaceMode::Work] {
        for (text, scope, control, read, write) in [
            (request, Scope::SoftwareControl, true, false, false),
            (
                "让已连接的窗口停留在与 codes.csv 首行同名的标签页",
                Scope::SoftwareControl,
                true,
                true,
                false,
            ),
            (
                "读取当前窗口的可见内容，保存为 notes.txt",
                Scope::Work,
                false,
                true,
                true,
            ),
            (
                "只读，核对当前窗口和 orders.csv 的内容",
                Scope::SoftwareRead,
                false,
                true,
                false,
            ),
            (
                "核对墨池和风铃的内容是否一致",
                Scope::SoftwareRead,
                false,
                false,
                false,
            ),
        ] {
            let r = classify(text, mode);
            assert_eq!(r.scope, scope, "{text}");
            let set = r.tool_set().unwrap();
            assert!(set.reason.starts_with("cooperate"));
            assert_eq!(tool_sets::by_version(set.version).unwrap().tools, set.tools);
            for tool in ["software_sessions", "software_observe"] {
                assert!(set.tools.contains(&tool))
            }
            assert_eq!(set.tools.contains(&"software_control"), control, "{text}");
            assert_eq!(set.tools.contains(&"read_file"), read, "{text}");
            assert_eq!(set.tools.contains(&"write_file"), write, "{text}");
            for tool in ["bash", "keyboard", "software_wechat_send", "open_url"] {
                assert!(!set.tools.contains(&tool))
            }
        }
    }
}
