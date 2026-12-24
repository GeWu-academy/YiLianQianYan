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

#[path = "chat_understanding_tests/routing.rs"]
mod routing;
