use super::*;

#[test]
fn wechat_draft_tool_pins_one_writable_window_before_approval() {
    let (_, runtime, host, registration) = setup(false);
    let tool = crate::tools::software::software_tools(runtime.clone())
        .into_iter()
        .find(|tool| tool.name() == "software_wechat_draft")
        .unwrap();
    let session = attached(&runtime, &host, &registration);
    let request = || serde_json::json!({"group":"cs一群","value":"cs2","replace":true});
    assert!(tool.prepare_call_arguments("chat", &mut request()).is_err());
    runtime
        .mutate(|inventory| {
            let config = &mut inventory
                .registrations
                .get_mut(&registration.id)
                .unwrap()
                .config;
            config.adapter = "wechat".into();
            config.allow_observe = true;
            Ok(())
        })
        .unwrap();
    assert!(tool
        .prepare_call_arguments("chat", &mut request())
        .unwrap_err()
        .contains("许可"));
    runtime
        .mutate(|inventory| {
            inventory
                .registrations
                .get_mut(&registration.id)
                .unwrap()
                .config
                .allow_actions = true;
            Ok(())
        })
        .unwrap();
    let mut approved = request();
    tool.prepare_call_arguments("chat", &mut approved).unwrap();
    assert_eq!(approved["target"], serde_json::json!(session.target()));
    assert!(tool.security_descriptor(&approved).is_ok());
    runtime
        .mutate(|inventory| {
            let mut second = session.clone();
            second.id = "other".into();
            inventory.sessions.insert(second.id.clone(), second);
            Ok(())
        })
        .unwrap();
    assert!(tool
        .prepare_call_arguments("chat", &mut request())
        .unwrap_err()
        .contains("多个"));
    runtime.stop(session.target()).unwrap();
    assert!(tool.security_descriptor(&approved).is_err());
    let mut fresh = request();
    tool.prepare_call_arguments("chat", &mut fresh).unwrap();
    assert_eq!(fresh["target"]["session_id"], "other");
    runtime
        .mutate(|inventory| {
            inventory
                .registrations
                .get_mut(&registration.id)
                .unwrap()
                .config
                .workspace_id = Some("other-project".into());
            Ok(())
        })
        .unwrap();
    assert!(tool.prepare_call_arguments("chat", &mut request()).is_err());
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
}
