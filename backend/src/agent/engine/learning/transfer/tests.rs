use super::*;
use serde_json::json;
use std::time::Duration;

#[test]
fn reconciliation_needs_a_completed_turn_and_is_reversible() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let next = || Learner::new(Some(&db), "new", Some("file_write"), "");
    let mut l = Learner::new(Some(&db), "initial", Some("file_write"), "");
    l.observe("read_file", true, "", Duration::ZERO);
    l.learned_reconciliation();
    assert!(!next().prefers_reconciliation());
    l.observe("write_file", true, "", Duration::ZERO);
    l.complete();
    assert!(next().prefers_reconciliation());
    next().reconciliation_missed();
    assert!(!next().prefers_reconciliation());
}
#[test]
fn long_turn_credits_verified_lookup_even_with_interleaved_observations() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let tools = ["read_file", "glob"].map(|name| json!({"function":{"name":name}}));
    let replay = || Learner::new(Some(&db), "another", Some("code_run"), "");
    let mut l = Learner::new(Some(&db), "training", Some("cooperate_input"), "");
    for _ in 0..8 {
        l.observe("software_sessions", true, "", Duration::ZERO);
        l.observe("software_observe", true, "", Duration::ZERO);
    }
    l.observe_call(
        &json!({"path":"source.yaml"}),
        "read_file",
        false,
        "file not found",
        Duration::ZERO,
    );
    l.observe("software_observe", true, "", Duration::ZERO);
    l.observe_listing(
        &json!({"pattern":"**/source.yaml"}),
        true,
        "folder/source.yaml",
    );
    l.observe("glob", true, "", Duration::ZERO);
    l.observe_call(
        &json!({"path":"folder/source.yaml"}),
        "read_file",
        true,
        "",
        Duration::ZERO,
    );
    assert_eq!(replay().locate_input("读取 fresh.json", &tools), None);
    l.complete();
    assert_eq!(
        replay().locate_input("读取 fresh.json", &tools).as_deref(),
        Some("**/fresh.json")
    );
    for intent in ["file_read", "file_write", "cooperate_input"] {
        let mut next = Learner::new(Some(&db), "other", Some(intent), "");
        assert_eq!(
            next.locate_input("读取 计划.txt", &tools).as_deref(),
            Some("**/计划.txt")
        );
    }
    assert!(replay().history.paths.is_empty());
    assert!(!serde_json::to_string(&replay().shared.events)
        .unwrap()
        .contains("source.yaml"));
}

#[test]
fn proven_lookup_binds_unique_fresh_paths_once_and_reverses_after_ineffective_search() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let tools = ["read_file", "glob"].map(|n| json!({"function":{"name":n}}));
    let mut source = Learner::new(Some(&db), "seed", Some("cooperate_input"), "");
    source.observe_call(
        &json!({"path":"first.txt"}),
        "read_file",
        false,
        "file not found",
        Duration::ZERO,
    );
    source.observe_listing(&json!({"pattern":"**/first.txt"}), true, "deep/first.txt");
    source.observe_call(
        &json!({"pattern":"**/first.txt"}),
        "glob",
        true,
        "",
        Duration::ZERO,
    );
    source.observe_call(
        &json!({"path":"deep/first.txt"}),
        "read_file",
        true,
        "",
        Duration::ZERO,
    );
    source.complete();
    let replay = || Learner::new(Some(&db), "new", Some("file_read"), "");
    let request = "读取 “附件 01.ini”，再回答";
    let plan=json!([{"op":"read_file","target":"参考 02.log"},{"op":"select","app":"destination","target":"$1"}]).to_string();
    assert_eq!(
        replay()
            .locate_plan_input("按参考 02.log 中的数据调整目标", &plan, &tools)
            .as_deref(),
        Some("**/参考 02.log")
    );
    assert!(replay()
        .locate_plan_input("按已知结果调整目标", &plan, &tools)
        .is_none());
    assert!(replay()
        .locate_plan_input("按 sub/参考 02.log 调整目标", &plan, &tools)
        .is_none());
    let mut now = replay();
    let pattern = now.locate_input(request, &tools).unwrap();
    assert_eq!(pattern, "**/附件 01.ini");
    let args = json!({"pattern":pattern});
    now.observe_listing(&args, true, "incoming/topic/附件 01.ini");
    assert_eq!(
        now.take_located_read(&tools),
        Some(json!({"path":"incoming/topic/附件 01.ini"}))
    );
    assert!(now.take_located_read(&tools).is_none());
    let mut restricted = replay();
    restricted.locate_input(request, &tools).unwrap();
    restricted.observe_listing(&args, true, "incoming/topic/附件 01.ini");
    assert!(restricted.take_located_read(&tools[1..]).is_none());
    let mut ambiguous = replay();
    ambiguous.locate_input(request, &tools).unwrap();
    ambiguous.observe_listing(&args, true, "a/附件 01.ini\nb/附件 01.ini");
    assert!(ambiguous.take_located_read(&tools).is_none());
    assert!(ambiguous.locate_input(request, &tools).is_none());
    let mut failed = replay();
    failed.locate_input(request, &tools).unwrap();
    failed.observe_listing(&args, true, "未找到匹配项");
    assert!(failed.take_located_read(&tools).is_none());
    assert!(replay().locate_input(request, &tools).is_none());
    let events = serde_json::to_string(&replay().shared.events).unwrap();
    assert!(!events.contains("附件") && !events.contains("first.txt"));
}

#[test]
fn unrelated_glob_never_counts_as_a_successful_location() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    for _ in 0..3 {
        let mut l = Learner::new(Some(&db), "training", Some("file_read"), "");
        l.observe_call(
            &json!({"path":"first.tsv"}),
            "read_file",
            false,
            "file not found",
            Duration::ZERO,
        );
        let args = json!({"pattern":"**/*.md"});
        l.observe_listing(&args, true, "notes/report.md");
        l.observe_call(&args, "glob", true, "", Duration::ZERO);
        l.observe_call(
            &json!({"path":"deep/first.tsv"}),
            "read_file",
            true,
            "",
            Duration::ZERO,
        );
        l.complete();
    }
    let l = Learner::new(Some(&db), "new", Some("file_read"), "");
    assert_eq!(l.shared.score("located_input", Cause::Missing, "glob"), 0);
    assert_eq!(l.shared.score("read_file", Cause::Missing, "glob"), 0);
}

#[test]
fn unrelated_read_does_not_promote_one_shot_preflight() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let mut l = Learner::new(Some(&db), "training", Some("file_read"), "");
    l.observe_call(
        &json!({"path":"lost.toml"}),
        "read_file",
        false,
        "file not found",
        Duration::ZERO,
    );
    l.observe("glob", true, "", Duration::ZERO);
    l.observe_call(
        &json!({"path":"notes.md"}),
        "read_file",
        true,
        "",
        Duration::ZERO,
    );
    l.complete();
    assert_eq!(l.shared.score("located_input", Cause::Missing, "glob"), 0);
}

#[test]
fn window_repair_requires_same_session_and_final_acceptance() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let current = || Learner::new(Some(&db), "another", Some("cooperate_output"), "");
    let mut l = Learner::new(Some(&db), "training", Some("cooperate_both"), "");
    let proof = |sid: &str, controls: Value| json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":sid},"controls":controls}}});
    l.observe("software_observe", true, "", Duration::ZERO);
    l.observe_window(&json!({"query":"@selected"}), &proof("first", json!([])));
    l.observe_window(&json!({}), &proof("second", json!([{"name":"private"}])));
    l.field_recovered("second");
    assert!(l.repairs.is_empty());
    l.observe_window(&json!({}), &proof("first", json!([{"name":"private"}])));
    l.field_recovered("first");
    assert!(!current().prefers_field_scan());
    l.complete();
    assert!(current().prefers_field_scan());
    assert!(!serde_json::to_string(&current().shared.events)
        .unwrap()
        .contains("private"));
    assert!(!Learner::new(Some(&db), "x", Some("code_run"), "").prefers_field_scan());
    current().field_scan_missed();
    assert!(!current().prefers_field_scan());
}

#[test]
fn transfers_between_domains_and_reverses_after_negative_feedback() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let pool = ["edit_file", "read_file", "glob"].map(|n| json!({"function":{"name":n}}));
    for _ in 0..2 {
        let mut sheet = Learner::new(Some(&db), "a", None, "制作表格");
        sheet.observe("edit_file", false, "用户私密路径 not found", Duration::ZERO);
        sheet.observe("read_file", true, "私人内容", Duration::ZERO);
        sheet.observe("edit_file", true, "", Duration::ZERO);
        sheet.complete();
    }
    let mut code = Learner::new(Some(&db), "b", None, "修复代码");
    assert!(code.history.paths.is_empty());
    assert_eq!(code.recommend(&pool), Some("read_file"));
    assert!(code.hint(&pool).unwrap().contains("本工作区"));
    assert_eq!(code.recommend(&pool[1..]), None);
    assert_eq!(code.recommend(&pool[..1]), None);
    let json = serde_json::to_string(&code.shared.events).unwrap();
    assert!(!json.contains("私"));
    code.observe("edit_file", false, "not found", Duration::ZERO);
    assert_eq!(code.recommend(&pool), Some("read_file"));
    code.observe("read_file", false, "file not found", Duration::ZERO);
    let mut doc = Learner::new(Some(&db), "c", None, "生成文档");
    assert_eq!(doc.recommend(&pool), None);
    doc.observe("edit_file", false, "not found", Duration::ZERO);
    assert_eq!(doc.recommend(&pool), Some("glob"));
}

#[test]
fn expiry_and_unverified_actions_do_not_bias_later_turns() {
    let db = Database::new(std::path::Path::new(":memory:")).unwrap();
    let mut l = Learner::new(Some(&db), "a", None, "生成文档");
    l.observe("edit_file", false, "file not found", Duration::ZERO);
    l.observe("glob", true, "", Duration::ZERO);
    assert!(l.shared.events.is_empty());
    l.complete();
    assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 1000);
    l.shared.events[0].at -= 14 * 86400;
    assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 500);
    l.shared.events[0].at -= 90 * 86400;
    assert_eq!(l.shared.score("edit_file", Cause::Missing, "glob"), 0);
}
