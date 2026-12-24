use super::*;
fn append(state: &mut AgentState, id: &str, name: &str, args: serde_json::Value, text: &str) {
    let call=serde_json::from_value(serde_json::json!({"id":id,"type":"function","function":{"name":name,"arguments":args.to_string()}})).unwrap();
    state.add_assistant_message(None, Some(vec![call]));
    state.add_tool_result(id.into(), name.into(), text.into());
}
#[test]
fn combined_inputs_and_alternative_outputs_require_separate_receipts() {
    let mut registry = ToolRegistry::with_defaults(".");
    registry.requirements = vec![
        &["read_file"],
        &["glob", "grep"],
        &["write_file", "edit_file"],
    ];
    let mut state = AgentState::new("test".into());
    append(
        &mut state,
        "old",
        "read_file",
        serde_json::json!({}),
        "prior",
    );
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("查找、读取并写入".into());
    assert_eq!(missing(&state, &registry).unwrap().group, 0);
    append(
        &mut state,
        "read",
        "read_file",
        serde_json::json!({}),
        "contents",
    );
    assert_eq!(missing(&state, &registry).unwrap().group, 1);
    append(
        &mut state,
        "g",
        "grep",
        serde_json::json!({}),
        "source: line",
    );
    let gap = missing(&state, &registry).unwrap();
    assert!(!gap.source && !gap.blocked && gap.group == 2);
    append(
        &mut state,
        "q",
        "write_file",
        serde_json::json!({}),
        r#"{"status":"not_executed","reason":"waiting_for_user_input"}"#,
    );
    assert!(!missing(&state, &registry).unwrap().blocked);
    append(
        &mut state,
        "edit",
        "edit_file",
        serde_json::json!({}),
        "文件已编辑: notes.txt",
    );
    assert!(missing(&state, &registry).is_none());
}
#[test]
fn vision_transcript_keeps_last_field_beyond_summary_limit() {
    let body = format!("{}\nlast field: Ω", "文".repeat(8192));
    let full = tool_content_for_model("vision_analysis", &body);
    assert_eq!(full, body);
    assert!(matches!(
        receipt("vision_analysis", &full),
        Evidence::Verified
    ));
    let summary = tool_content_for_model("read_file", &body);
    assert!(!summary.contains("last field"));
    assert!(matches!(
        receipt("vision_analysis", &summary),
        Evidence::Blocked
    ));
    assert!(matches!(receipt("read_file", &summary), Evidence::Verified));
}

#[test]
fn failed_vision_is_not_evidence_on_resume_or_in_another_turn() {
    let mut state = AgentState::new("test".into());
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("读取图片".into());
    let failure = failed_tool_content("vision_analysis", "服务没有返回可用内容".into());
    append(
        &mut state,
        "model-call-1",
        "vision_analysis",
        serde_json::json!({"resource_id":"r"}),
        &failure,
    );
    assert!(has_failed_vision(&state));
    assert!(matches!(
        receipt("vision_analysis", &failure),
        Evidence::Blocked
    ));
    assert!(matches!(
        receipt("vision_analysis", "识图未返回文本"),
        Evidence::Blocked
    ));
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("继续其他工作".into());
    assert!(!has_failed_vision(&state));
}

#[test]
fn each_bound_image_requires_its_own_observation() {
    let mut registry = ToolRegistry::with_defaults(".");
    registry.requirements = vec![&["vision_analysis"], &["write_file"]];
    registry.image_inputs = vec!["a".into(), "b".into()];
    let mut state = AgentState::new("test".into());
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("读取两张图片".into());
    for (id, image) in [("one", "a"), ("again", "a"), ("unrelated", "c")] {
        append(
            &mut state,
            id,
            "vision_analysis",
            serde_json::json!({"resource_id":image}),
            "content",
        );
    }
    assert_eq!(
        missing(&state, &registry).unwrap().image.as_deref(),
        Some("b")
    );
    append(
        &mut state,
        "two",
        "vision_analysis",
        serde_json::json!({"resource_id":"b"}),
        "content",
    );
    assert_eq!(missing(&state, &registry).unwrap().name, "write_file");
}
#[test]
fn an_unknown_or_denied_write_is_not_repeated() {
    let mut registry = ToolRegistry::with_defaults(".");
    registry.requirements = vec![&["write_file"]];
    for content in [
        "当前权限策略禁止使用 write_file",
        r#"{"status":"result_unknown"}"#,
        "文件已写入: notes.txt",
    ] {
        let mut state = AgentState::new("test".into());
        state.set_turn_user_start(state.messages.len());
        state.add_user_message("交付".into());
        append(
            &mut state,
            "old",
            "write_file",
            serde_json::json!({"path":"notes.txt"}),
            content,
        );
        let mut call = state.messages[state.messages.len() - 2]
            .tool_calls
            .as_ref()
            .unwrap()[0]
            .clone();
        call.id = "new".into();
        assert!(duplicate_mutation(&state, &call));
        if !content.starts_with("文件已写入:") {
            assert!(missing(&state, &registry).unwrap().blocked)
        }
    }
    assert!(interrupted("需要授权后继续。"));
    assert!(interrupted("请确认保存范围？"));
}
#[test]
fn lesson_completion_requires_real_current_receipt() {
    let mut state = AgentState::new("lesson".into());
    state.set_turn_user_start(1);
    state.add_user_message("给我详细讲解圆的面积".into());
    let call=serde_json::from_value(serde_json::json!({"id":"p","type":"function","function":{"name":"create_document","arguments":r#"{"title":"圆","summary":"半径增加一倍，面积变为四倍。"}"#}})).unwrap();
    state.add_assistant_message(None, Some(vec![call]));
    assert!(lesson_reply(&state).is_none());
    state.add_tool_result("p".into(), "create_document".into(), "拒绝了操作".into());
    assert!(lesson_reply(&state).is_none());
    state.messages.last_mut().unwrap().content = Some(
        r#"{"kind":"interactive_page","resource_id":"r","output_id":"o","verified":true}"#.into(),
    );
    assert_eq!(
        lesson_reply(&state).as_deref(),
        Some("半径增加一倍，面积变为四倍。")
    );
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("再多给一个例子".into());
    assert!(lesson_reply(&state).is_none());
}
#[test]
fn waiting_for_an_answer_is_not_a_failed_or_successful_action() {
    let mut registry = ToolRegistry::with_defaults(".");
    registry.turn_intent = Some("create_document");
    let tools = [serde_json::json!({"function":{"name":"create_document"}})];
    let mut state = AgentState::new("test".into());
    state.set_turn_user_start(1);
    state.add_user_message("制作 Word".into());
    let call=serde_json::from_value(serde_json::json!({"id":"d","type":"function","function":{"name":"create_document","arguments":"{}"}})).unwrap();
    state.add_assistant_message(None, Some(vec![call]));
    state.add_tool_result(
        "d".into(),
        "create_document".into(),
        r#"{"status":"not_executed","reason":"waiting_for_user_input"}"#.into(),
    );
    let unstarted = pending(&state, &registry, &tools).unwrap();
    assert!(unstarted.can_request_once() && unstarted.needs_action("已生成 Word"));
    state.messages.last_mut().unwrap().content = Some("操作被拒绝".into());
    assert!(!pending(&state, &registry, &tools)
        .unwrap()
        .can_request_once());
    state.messages.last_mut().unwrap().content =
        Some(r#"{"verified":true,"resource_id":"actual"}"#.into());
    assert!(pending(&state, &registry, &tools).is_none());
}
#[test]
fn an_unexecuted_file_claim_gets_no_credit_from_history_or_another_tool() {
    let mut registry = ToolRegistry::with_defaults(".");
    registry.turn_intent = Some("file_write");
    let tools = registry.to_openai_tools();
    let mut state = AgentState::new("test".into());
    state.add_tool_result(
        "previous".into(),
        "write_file".into(),
        "文件已写入: old.txt".into(),
    );
    state.set_turn_user_start(state.messages.len());
    state.add_user_message("创建 copy.txt".into());
    let missing = pending(&state, &registry, &tools).unwrap();
    assert!(missing.needs_action("已创建文件 copy.txt，内容为 SPRING-526。"));
    assert!(!missing.needs_action("用户拒绝，未执行。"));
    assert!(!missing.needs_action("请提供文件名。"));
    assert!(!pending(&state, &registry, &[]).unwrap().can_request_once());
    let call=serde_json::from_value(serde_json::json!({"id":"op","type":"function","function":{"name":"write_file","arguments":"{}"}})).unwrap();
    state.add_assistant_message(None, Some(vec![call]));
    state.add_tool_result("op".into(), "write_file".into(), "写入失败".into());
    let failed = pending(&state, &registry, &tools).unwrap();
    assert!(!failed.can_request_once());
    state.messages.last_mut().unwrap().content = Some("文件已写入: copy.txt (10 字符)".into());
    assert!(pending(&state, &registry, &tools).is_none());
}
