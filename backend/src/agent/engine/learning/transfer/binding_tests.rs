use super::*;
use serde_json::json;
#[test]
fn bind_only_explicit_source_names_and_only_after_accepted_recovery() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let tools = ["read_file", "glob"].map(|n| json!({"function":{"name":n}}));
    let mut l = Learner::new(Some(&db), "a", None, "创建表格");
    for _ in 0..2 {
        l.observe(
            "read_file",
            false,
            "系统找不到指定的文件。",
            std::time::Duration::ZERO,
        );
        l.observe("glob", true, "some-file", std::time::Duration::ZERO);
        l.complete();
    }
    let mut next = Learner::new(Some(&db), "b", Some("code_run"), "运行脚本");
    assert_eq!(
        next.locate_input("读取 data.json，运行脚本", &tools)
            .as_deref(),
        Some("**/data.json")
    );
    for input in [
        "生成 data.json",
        "读取 ../data.json",
        "读取 a.json.bak",
        "读取 a.json，不要搜索",
        "第一步读取 a.json",
    ] {
        assert_eq!(next.locate_input(input, &tools), None);
    }
    assert_eq!(next.locate_input("读取 a.json", &tools[..1]), None);
}
