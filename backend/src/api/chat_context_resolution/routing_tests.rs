use super::transfer::{grounded_export, transfer_from_spec};
use super::*;
#[test]
fn selection_does_not_enable_editing_or_override_a_global_prohibition() {
    let apps = vec!["review".to_owned()];
    let spec = json!({"source":"sequence","select":"review","items":["DD","AA"]});
    for (request, allow) in [
        ("在 review 依次选中 DD、AA，不修改文档内容", true),
        ("只读，依次选中 review 的 DD、AA，不修改内容", false),
        ("仅查看，不要切换 review 的 DD、AA，不修改内容", false),
    ] {
        let raw = chat_understanding::understand_with_software(
            request,
            None,
            false,
            false,
            WorkspaceMode::Auto,
            &apps,
        );
        let r = transfer_from_spec(&spec, request, &[], &apps).unwrap();
        let next = route_for(&r, &raw, WorkspaceMode::Auto, &apps);
        assert_eq!(
            next.is_some_and(|n| n.scope == Scope::SoftwareControl),
            allow,
            "{request}"
        );
    }
}
#[test]
fn ordered_targets_are_grounded_in_the_current_utterance() {
    let apps = vec!["review".to_owned()];
    let data = json!({"source":"sequence","select":"review","items":["DD","AA","CC"]});
    assert!(transfer_from_spec(&data, "选中 AA DD CC", &[], &apps).is_none());
    let r = transfer_from_spec(&data, "选中 DD AA CC", &[], &apps).unwrap();
    assert_eq!(
        serde_json::from_str::<Vec<Value>>(&r.plan.unwrap())
            .unwrap()
            .len(),
        3
    );
}
#[test]
fn export_retry_needs_all_operands_in_the_original_request() {
    let apps = vec!["监控面板".to_owned()];
    let req = "将监控面板的水位抄录至 level.txt";
    let mut spec = json!({"window":"监控面板","field":"水位","instruction":"抄录至","destination":"level.txt"});
    let r = grounded_export(&spec, req, &apps).unwrap();
    assert_eq!(r.input, "software");
    assert_eq!(r.action, "create");
    let next = route_for(
        &r,
        &chat_understanding::understand(req, None, false, false, WorkspaceMode::Auto),
        WorkspaceMode::Auto,
        &apps,
    )
    .unwrap();
    let tools = next.tool_set().unwrap().tools;
    assert!(
        tools.contains(&"software_observe")
            && tools.contains(&"write_file")
            && !tools.contains(&"software_control")
    );
    assert!(grounded_export(&spec, "监控面板的水位在 level.txt 吗", &apps).is_none());
    spec["destination"] = json!("other.txt");
    assert!(grounded_export(&spec, req, &apps).is_none());
}
#[test]
fn bound_operand_must_come_from_a_cited_turn_and_a_registered_window() {
    let records = vec![
        json!({"i":0,"role":"user","text":"同步"}),
        json!({"i":1,"role":"assistant","text":"读回「海星」"}),
    ];
    let mut data = json!({"select":"样品库","source":"history","value":"海星"});
    let apps = vec!["样品库".to_owned()];
    assert!(transfer_from_spec(&data, "选择该项", &records, &[]).is_none());
    assert!(transfer_from_spec(&data, "选择该项", &records, &apps)
        .unwrap()
        .plan
        .unwrap()
        .contains("海星"));
    data["value"] = json!("推测值");
    assert!(transfer_from_spec(&data, "选择该项", &records, &apps).is_none());
}
#[test]
fn transfer_carries_a_fresh_value_through_both_destinations() {
    let data =
        json!({"source":"field","from":"来源","value":"编号","select":"目标","save":"item.txt"});
    let apps = vec!["来源".into(), "目标".into()];
    assert!(transfer_from_spec(&data, "选择", &[], &apps).is_none());
    let r = transfer_from_spec(&data, "选择并保存为 item.txt", &[], &apps).unwrap();
    let steps: Value = serde_json::from_str(&r.plan.unwrap()).unwrap();
    assert_eq!(steps[1]["target"], "$1");
    assert_eq!(steps[2]["expect"], "$2");
}
#[test]
fn a_bound_window_goal_is_not_limited_to_reading_the_prior_file() {
    let names = vec!["排班".to_owned()];
    let current = "让它也跟着切过去";
    let raw = chat_understanding::understand(current, None, false, false, WorkspaceMode::Auto);
    let r = Resolution {
        plan: None,
        goal: "把当前工作簿定位到之前文件中的线路名".into(),
        action: "operate".into(),
        target: "software".into(),
        input: "file".into(),
        relation: "reference".into(),
        sources: vec![0],
        anchor: current.into(),
        todo: None,
        clarification: None,
    };
    let next = route_for(&r, &raw, WorkspaceMode::Auto, &names).unwrap();
    assert_eq!(next.scope, Scope::SoftwareControl);
    assert!(next.tool_set().unwrap().tools.contains(&"software_control"));
    assert!(next.tool_set().unwrap().tools.contains(&"read_file"));
    let mut export = r.clone();
    export.input = "software".into();
    export.target = "file".into();
    export.action = "create".into();
    export.goal = "记录现值到 snapshot.txt".into();
    let out = route_for(&export, &raw, WorkspaceMode::Auto, &names).unwrap();
    let tools = out.tool_set().unwrap().tools;
    assert!(tools.contains(&"software_observe") && tools.contains(&"write_file"));
    assert!(!tools.contains(&"software_control"));
    let restricted =
        chat_understanding::understand("只读，不要改动", None, false, false, WorkspaceMode::Auto);
    assert!(route_for(&r, &restricted, WorkspaceMode::Auto, &names)
        .is_none_or(|v| matches!(v.scope, Scope::SoftwareRead | Scope::Read)));
}
