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
