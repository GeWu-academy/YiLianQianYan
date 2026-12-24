use super::*;
fn setup() -> (Flow, Vec<Value>) {
    let mut f = Flow::default();
    f.sessions.insert("s".into(), ("source".into(), false));
    f.sessions.insert("d".into(), ("destination".into(), true));
    let tools = [
        "software_control",
        "software_observe",
        "read_file",
        "write_file",
    ]
    .map(|name| json!({"function":{"name":name}}));
    (f, tools.to_vec())
}
fn observe(f: &mut Flow, app: &str, n: u64, c: Value) {
    let proof = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":app,"generation":n},"id":format!("{app}{n}"),"controls":[c]}}});
    f.observe(
        "software_observe",
        &json!({"query":"field"}),
        &ToolResult::success_with_structured("ok", Some(proof)),
        true,
        Path::new("."),
    );
}
#[test]
fn restart_keeps_verified_prefix_and_only_reads_back_pending_control() {
    let (mut f, tools) = setup();
    f.install(r#"[{"op":"select","app":"d","target":"Alpha"},{"op":"select","app":"d","target":"Beta"},{"op":"select","app":"d","target":"Gamma"}]"#,&tools).unwrap();
    observe(&mut f, "d", 8, json!({"name":"Alpha","selected":true}));
    f.waiting = Some(9);
    let (_, state) = f.checkpoint().unwrap();
    let (mut resumed, _) = setup();
    resumed.generations.insert("d".into(), 15);
    resumed.restore(&state, &tools, Path::new(".")).unwrap();
    assert_eq!(resumed.verified_steps(), 1);
    let (tool, args) = resumed.next_window_call().unwrap();
    assert_eq!(tool, "software_observe");
    assert_eq!(args["query"], "Beta");
    observe(
        &mut resumed,
        "d",
        15,
        json!({"name":"Beta","selected":true}),
    );
    assert_eq!(resumed.verified_steps(), 2);
    assert_eq!(resumed.current().unwrap().target, "Gamma");
    let (mut revoked, _) = setup();
    revoked.sessions.clear();
    assert!(revoked.restore(&state, &tools, Path::new(".")).is_err());
}
#[test]
fn accepted_plan_budget_counts_real_control_rounds_and_requires_fresh_proof() {
    let (mut flow, tools) = setup();
    let steps = (0..14)
        .map(|i| json!({"op":"select","app":"d","target":format!("item-{i}")}))
        .collect::<Vec<_>>();
    flow.install(&json!(steps).to_string(), &tools).unwrap();
    assert_eq!(flow.planned_rounds(), 42);
    assert_eq!(flow.verified_steps(), 0);
    observe(&mut flow, "d", 1, json!({"name":"item-0","selected":true}));
    assert_eq!(flow.verified_steps(), 1);
}
#[test]
fn unique_search_result_binds_the_current_input_only_after_a_miss() {
    let (mut flow, tools) = setup();
    flow.objective = "读取 artifact.txt 并选择目标".into();
    flow.install(
        r#"[{"op":"read_file","target":"artifact.txt"},{"op":"select","app":"d","target":"$1"}]"#,
        &tools,
    )
    .unwrap();
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let file = root.join("sub/artifact.txt");
    std::fs::write(&file, "result").unwrap();
    flow.bind_input(None, &root);
    let (name, args) = flow.next_input_call().unwrap();
    assert_eq!(name, "read_file");
    flow.observe(
        name,
        &args,
        &ToolResult::error("not found (os error 2)"),
        false,
        &root,
    );
    let (name, args) = flow.next_input_call().unwrap();
    assert_eq!(name, "glob");
    flow.observe(
        name,
        &args,
        &ToolResult::success(file.display().to_string()),
        true,
        &root,
    );
    let (name, args) = flow.next_input_call().unwrap();
    assert_eq!(args["path"], file.display().to_string());
    flow.observe(name, &args, &ToolResult::success("result"), true, &root);
    assert_eq!(flow.current().unwrap().target, "result");
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(root.join("sub")).unwrap();
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn empty_selection_widens_then_checks_the_named_field_again() {
    let (mut f, tools) = setup();
    f.objective = "把批次编号传到目标".into();
    f.install(r#"[{"op":"observe","app":"s","target":"@selected"},{"op":"select","app":"d","target":"$1"}]"#,&tools).unwrap();
    let probe = f.probe().unwrap();
    let proof = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":"s","generation":1},"controls":[]}}});
    f.observe(
        "software_observe",
        &probe,
        &ToolResult::success_with_structured("ok", Some(proof)),
        true,
        Path::new("."),
    );
    assert!(f.probe().unwrap().get("query").is_none());
    let view = json!({"role":"document","visible_text":"批次编号\nF8\n区域\nA"});
    observe(&mut f, "s", 1, view.clone());
    assert!(f.values.is_empty());
    assert!(f.probe().is_some());
    observe(&mut f, "s", 1, view);
    assert_eq!(f.current().unwrap().target, "F8");
}
#[test]
fn unrelated_controls_cannot_keep_a_failed_plan_alive() {
    let (mut f, tools) = setup();
    let plan = r#"[{"op":"select","app":"d","target":"obsolete"}]"#;
    f.install(plan, &tools).unwrap();
    for i in 1..=2 {
        observe(
            &mut f,
            "d",
            i,
            json!({"enabled":true,"name":"alternative","actions":["select"]}),
        );
    }
    assert!(f.planning());
    assert!(f.instructions(&tools).contains("alternative"));
    f.install(plan, &tools).unwrap();
    assert!(f.planning());
}
#[test]
fn selection_uses_only_a_unique_actionable_control_from_the_current_view() {
    let (mut f, tools) = setup();
    f.install(r#"[{"app":"d","op":"select","target":"item"}]"#, &tools)
        .unwrap();
    assert_eq!(f.next_window_call().unwrap().0, "software_observe");
    observe(
        &mut f,
        "d",
        3,
        json!({"name":"item","enabled":true,"actions":["select"],"id":"c"}),
    );
    let (tool, args) = f.next_window_call().unwrap();
    assert_eq!(tool, "software_control");
    assert!(f.before(tool, &args, Path::new(".")).is_ok());
    let ctl = f.view.as_ref().unwrap()["controls"][0].clone();
    f.view.as_mut().unwrap()["controls"]
        .as_array_mut()
        .unwrap()
        .push(ctl);
    assert!(f.next_window_call().is_none());
}
#[test]
fn resolved_history_does_not_require_a_fictitious_source_step() {
    let (base, tools) = setup();
    let mut f = Flow::for_transfer("选中与此前结果同名的蓝色标签", "cooperate_history");
    f.sessions = base.sessions;
    f.install(r#"[{"op":"select","app":"d","target":"蓝色"}]"#, &tools)
        .unwrap();
    assert!(!f.planning());
    assert!(!f.finished());
}
#[test]
fn live_export_repairs_a_stale_plan_and_verifies_an_edit() {
    let (base, tools) = setup();
    let mut f = Flow::for_transfer("归档现值", "cooperate_output");
    f.sessions = base.sessions;
    f.install(r#"[{"op":"observe","app":"s","target":"@selected"},{"op":"write_file","target":"result.txt","expect":"old"}]"#,&tools).unwrap();
    assert!(f.planning());
    f.install(r#"[{"op":"observe","app":"s","target":"@selected","expect":"old"},{"op":"write_file","target":"result.txt","expect":"$1"}]"#,&tools).unwrap();
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"e","name":"fresh","selected":true}),
    );
    assert_eq!(f.current().unwrap().expect, "fresh");
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&root).unwrap();
    let path = root.join("result.txt");
    for val in ["old", "fresh"] {
        std::fs::write(&path, val).unwrap();
        f.observe(
            "edit_file",
            &json!({"path":"result.txt"}),
            &ToolResult::success("ok"),
            true,
            &root,
        );
        assert_eq!(f.finished(), val == "fresh");
    }
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn import_requires_a_file_reference_even_after_an_incomplete_plan() {
    let (base, tools) = setup();
    let mut f = Flow::for_transfer("照文件来", "cooperate_input");
    f.sessions = base.sessions;
    f.install(
        r#"[{"op":"read_file","target":"source.txt"},{"op":"select","app":"d","target":"old"}]"#,
        &tools,
    )
    .unwrap();
    assert!(f.planning());
    f.install(
        r#"[{"op":"observe","app":"s","target":"@selected"},{"op":"read_file","target":"source.txt"},{"op":"select","app":"d","target":"$2"}]"#,
        &tools,
    )
    .unwrap();
    assert!(!f.planning());
    assert_eq!(f.steps.len(), 2);
    assert_eq!(f.steps[1].target, "$1");
}
#[test]
fn observed_values_drive_transfer_and_destination_needs_fresh_evidence() {
    let (mut f, tools) = setup();
    f.install(r#"[{"op":"observe","app":"s","target":"@selected"},{"op":"select","app":"d","target":"$1"}]"#,&tools).unwrap();
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"e","name":"unseen value","selected":true}),
    );
    assert_eq!(f.current().unwrap().target, "unseen value");
    let args = json!({"target":{"session_id":"d"},"action":"select","observation_id":"d2","element_id":"a"});
    assert!(f.before("software_control", &args, Path::new(".")).is_err());
    observe(
        &mut f,
        "d",
        2,
        json!({"id":"a","name":"unseen value","selected":false}),
    );
    f.before("software_control", &args, Path::new(".")).unwrap();
    let proof = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"session":{"id":"d","generation":3}}});
    f.observe(
        "software_control",
        &args,
        &ToolResult::success_with_structured("ok", Some(proof)),
        true,
        Path::new("."),
    );
    assert!(f.before("software_control", &args, Path::new(".")).is_err());
    observe(
        &mut f,
        "d",
        2,
        json!({"id":"a","name":"unseen value","selected":true}),
    );
    observe(
        &mut f,
        "s",
        3,
        json!({"id":"a","name":"unseen value","selected":true}),
    );
    assert!(!f.finished());
    observe(
        &mut f,
        "d",
        3,
        json!({"id":"a","name":"unseen value","selected":true}),
    );
    assert!(f.finished());
}
#[test]
fn preserve_verified_prefix_when_replanning() {
    let (mut f, tools) = setup();
    f.install(r#"[{"op":"observe","app":"s","target":"field","extract":"last_number"},{"op":"select","app":"d","target":"$1"}]"#,&tools).unwrap();
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"1","name":"field","visible_text":"item 827"}),
    );
    f.rejected();
    f.rejected();
    assert!(f.planning());
    f.install(
        r#"[{"op":"set_value","app":"d","target":"subject","expect":"Item $1"}]"#,
        &tools,
    )
    .unwrap();
    assert_eq!(f.current().unwrap().expect, "Item 827");
    assert!(!f.planning());
}
#[test]
fn observations_provide_data_without_extra_discovery_stages() {
    let (mut f, tools) = setup();
    f.install(r#"[{"op":"observe","app":"s","target":"field"},{"op":"observe","app":"d","target":"items"},{"op":"select","app":"d","target":"$1"},{"op":"observe","app":"d","target":"@selected"},{"op":"write_file","target":"out.txt","expect":"$4"}]"#,&tools).unwrap();
    assert_eq!(f.steps.len(), 3);
    assert_eq!(f.steps[2].expect, "$2");
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"v","role":"document","visible_text":"field\nxy-31\nother"}),
    );
    assert_eq!(f.current().unwrap().target, "xy-31");
}
#[test]
fn reading_alone_cannot_satisfy_a_state_change() {
    let (base, tools) = setup();
    let mut f = Flow::new("让另一窗口选中同名项目");
    f.sessions = base.sessions;
    f.install(r#"[{"app":"s","op":"observe","target":"field"}]"#, &tools)
        .unwrap();
    assert!(f.planning());
    f.install(
        r#"[{"app":"s","op":"observe","target":"field"},{"app":"d","op":"select","target":"$1"}]"#,
        &tools,
    )
    .unwrap();
    assert_eq!(f.probe().unwrap()["app"], "source");
    assert!(f.probe().is_none());
    observe(
        &mut f,
        "s",
        1,
        json!({"role":"document","id":"t","visible_text":"field\nAB"}),
    );
    assert_eq!(f.probe().unwrap()["query"], "AB");
    assert!(f.receipt().is_none());
}
#[test]
fn selection_must_be_unique_and_scoped() {
    let (mut f, tools) = setup();
    f.install(
        r#"[{"op":"observe","app":"s","target":"@selected"}]"#,
        &tools,
    )
    .unwrap();
    assert_eq!(f.probe().unwrap()["query"], "@selected");
    assert!(!f.finished());
    let proof = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":"s","generation":1},"controls":[{"id":"one","selected":true,"name":"first"},{"id":"two","selected":true,"name":"second"}]}}});
    f.observe(
        "software_observe",
        &json!({"query":"@selected"}),
        &ToolResult::success_with_structured("ok", Some(proof)),
        true,
        Path::new("."),
    );
    assert!(!f.finished());
}
#[test]
fn disambiguation_requires_new_matching_observation() {
    let (mut f, tools) = setup();
    f.install(
        r#"[{"app":"s","op":"observe","target":"@selected"}]"#,
        &tools,
    )
    .unwrap();
    let proof = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"target":{"session_id":"s","generation":9},"controls":[{"id":"x","role":"tab","name":"x","automation_id":"main","selected":true},{"id":"y","role":"tab","name":"y","automation_id":"document","selected":true}]}}});
    let result = ToolResult::success_with_structured("ok", Some(proof));
    f.observe(
        "software_observe",
        &json!({"query":"@selected"}),
        &result,
        true,
        Path::new("."),
    );
    assert!(f.planning());
    f.install("2", &tools).unwrap();
    assert!(!f.finished());
    f.observe(
        "software_observe",
        &json!({"query":"@selected"}),
        &result,
        true,
        Path::new("."),
    );
    assert_eq!(f.values, vec!["y"]);
}
#[test]
fn alias_requires_current_evidence_then_transfers_the_value() {
    let (mut f, tools) = setup();
    f.objective = "将货架位置的内容复制给接收端，接着保存回执".into();
    f.install(r#"[{"op":"observe","app":"s","target":"存放区位"},{"op":"select","app":"d","target":"$1"},{"op":"write_file","target":"note.txt","expect":"$2"}]"#,&tools).unwrap();
    let view = json!({"role":"document","id":"form","visible_text":"库位：乙区-8\n托盘：103"});
    observe(&mut f, "s", 1, view.clone());
    assert!(f.planning());
    let choice = f.choices.iter().find(|x| x["field"] == "库位").unwrap()["index"].to_string();
    assert!(f.instructions(&tools).contains("存放区位"));
    f.install(&choice, &tools).unwrap();
    assert!(f.values.is_empty());
    assert!(f.probe().is_some());
    observe(&mut f, "s", 1, view);
    assert_eq!(f.current().unwrap().target, "乙区-8");
    f.rejected();
    f.rejected();
    f.install(r#"[{"op":"select","app":"d","target":"$1"}]"#, &tools)
        .unwrap();
    assert!(f.planning(), "a retry cannot discard the outstanding file");
    f.install(r#"[{"op":"select","app":"d","target":"$1"},{"op":"write_file","target":"note.txt","expect":"$2"}]"#,&tools).unwrap();
    assert_eq!(f.current().unwrap().target, "乙区-8");
}
#[test]
fn changed_alias_does_not_publish_stale_value() {
    let (mut f, tools) = setup();
    f.install(
        r#"[{"op":"observe","app":"s","target":"业务识别码"}]"#,
        &tools,
    )
    .unwrap();
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"panel","role":"document","visible_text":"ID\nK2"}),
    );
    f.install("1", &tools).unwrap();
    observe(
        &mut f,
        "s",
        1,
        json!({"id":"panel","role":"document","visible_text":"ID\nK3"}),
    );
    assert!(f.values.is_empty());
    assert!(f.probe().is_some());
}
#[test]
fn invalid_or_unauthorized_plan_cannot_act() {
    for body in [
        r#"[{"op":"select","app":"s","target":"any"}]"#,
        r#"[{"op":"select","app":"d","target":"$1"}]"#,
        r#"[{"op":"observe","app":"unknown","target":"label"}]"#,
    ] {
        let (mut f, tools) = setup();
        f.install(body, &tools).unwrap();
        assert!(f.planning());
        assert!(!f.finished());
    }
}
