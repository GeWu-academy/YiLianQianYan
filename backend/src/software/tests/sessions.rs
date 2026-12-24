use super::*;

#[test]
fn isolated_launch_reuses_receipt_only_for_the_same_desktop_and_keeps_permissions() {
    let (_, runtime, host, registration) = setup(false);
    host.candidates.lock().clear();
    let operation = op();
    let launch = |isolated| {
        runtime.launch_on_desktop(
            &registration.id,
            registration.revision,
            &registration.config.executable,
            &operation,
            isolated,
        )
    };
    let first = launch(true).unwrap();
    assert_eq!(first.window.mode, "isolated");
    assert_eq!(launch(true).unwrap().id, first.id);
    assert_eq!(
        launch(false).unwrap_err().code,
        "software_operation_conflict"
    );
    assert_eq!(host.launches.load(Ordering::Acquire), 1);
    assert_eq!(
        runtime.pin_preview(first.target()).unwrap_err().code,
        "software_observation_not_authorized"
    );
    assert_eq!(runtime.supervision_status(&first)["enabled"], false);
    assert!(runtime
        .ensure_ai_allowed(&first.target(), "control")
        .is_err());
}

#[test]
fn new_desktop_rejects_duplicate_move_from_old_generation() {
    let (_, runtime, host, registration) = setup(true);
    let original = attached(&runtime, &host, &registration);
    let operation = op();
    let moved = runtime
        .move_desktop(original.target(), "new", &operation)
        .unwrap();
    assert_eq!(moved.window.mode, "virtual");
    let again = runtime
        .move_desktop(original.target(), "new", &operation)
        .unwrap_err();
    assert_eq!(again.code, "stale_software_target");
    assert_eq!(runtime.sessions().unwrap()[0].generation, moved.generation);
}

#[test]
fn desktop_moves_respect_generation_and_windows_refusal() {
    let (_, runtime, host, registration) = setup(true);
    let original = attached(&runtime, &host, &registration);
    assert_eq!(
        runtime
            .move_desktop(original.target(), "invalid", &op())
            .unwrap_err()
            .code,
        "invalid_desktop"
    );
    assert_eq!(
        runtime
            .move_desktop(
                original.target(),
                "00000000-0000-0000-0000-000000000001",
                &op()
            )
            .unwrap_err()
            .code,
        "desktop_move_refused"
    );
    assert_eq!(runtime.sessions().unwrap()[0].window.mode, "independent");
    let moved = runtime
        .move_desktop(original.target(), &op(), &op())
        .unwrap();
    assert_eq!(moved.window.mode, "virtual");
    assert!(moved.generation > original.generation);
    assert_eq!(
        runtime
            .move_desktop(original.target(), &op(), &op())
            .unwrap_err()
            .code,
        "stale_software_target"
    );
}

#[test]
fn preview_rechecks_screen_permission_and_stops_on_disconnect() {
    let (_, runtime, host, registration) = setup(true);
    let session = attached(&runtime, &host, &registration);
    runtime.pin_preview(session.target()).unwrap();
    assert!(runtime.read_preview(true).unwrap().get("png").is_none());
    assert!(runtime.read_preview(false).unwrap()["png"].is_string());
    host.hidden.store(true, Ordering::Release);
    assert_eq!(runtime.read_preview(false).unwrap()["paused"], true);
    host.hidden.store(false, Ordering::Release);
    runtime.unpin_preview("unrelated");
    assert_eq!(runtime.preview_session(), Some(session.id.clone()));
    runtime
        .db
        .conn()
        .execute(
            "UPDATE local_onboarding SET profile=?1",
            [r#"{"permissions":{"screen":false}}"#],
        )
        .unwrap();
    assert!(runtime.read_preview(false).unwrap().is_null());
    assert!(runtime.preview_session().is_none());
    assert_eq!(
        runtime.pin_preview(session.target()).unwrap_err().code,
        "screen_capture_disabled"
    );
    runtime
        .db
        .conn()
        .execute(
            "UPDATE local_onboarding SET profile=?1",
            [r#"{"permissions":{"screen":true}}"#],
        )
        .unwrap();
    runtime.pin_preview(session.target()).unwrap();
    runtime.release(session.target(), &op()).unwrap();
    assert!(runtime.read_preview(false).unwrap().is_null());
}

#[test]
fn permission_revocation_invalidates_binding_and_stops_session() {
    let (_, runtime, host, registration) = setup(true);
    let session = attached(&runtime, &host, &registration);
    let old_binding = runtime.binding(&session.target()).unwrap();
    let old_epoch = runtime.authorization_epoch();
    let mut config = registration.config.clone();
    config.allow_actions = false;
    let revised = runtime
        .update(&registration.id, registration.revision, config)
        .unwrap();
    assert!(revised.revision > registration.revision);
    assert!(runtime.authorization_epoch() > old_epoch);
    assert!(runtime.binding(&session.target()).is_err());
    let stopped = runtime.sessions().unwrap().pop().unwrap();
    assert_eq!(stopped.state, "stopped");
    assert_ne!(runtime.binding(&stopped.target()).unwrap(), old_binding);
    let active = runtime.resume(stopped.target()).unwrap();
    assert_eq!(
        runtime
            .ensure_ai_allowed(&active.target(), "control")
            .unwrap_err()
            .code,
        "software_actions_not_authorized"
    );
}
#[test]
fn live_grant_keeps_window_and_invalidates_previous_target() {
    let (_, runtime, host, reg) = setup(false);
    let session = attached(&runtime, &host, &reg);
    let mut config = reg.config.clone();
    config.allow_observe = true;
    config.allow_actions = true;
    let next = runtime
        .update(&reg.id, reg.revision, config.clone())
        .unwrap();
    let now = runtime.sessions().unwrap().pop().unwrap();
    assert_eq!(now.state, "active");
    assert_eq!(now.window.identity, session.window.identity);
    assert!(runtime
        .ensure_ai_allowed(&session.target(), "control")
        .is_err());
    assert!(runtime.ensure_ai_allowed(&now.target(), "control").is_ok());
    config.name = "Different".into();
    assert_eq!(
        runtime
            .update(&reg.id, next.revision, config)
            .unwrap_err()
            .code,
        "software_session_active"
    );
}

#[test]
fn restart_marks_sessions_interrupted_without_any_native_replay() {
    let (db, runtime, host, registration) = setup(true);
    let session = attached(&runtime, &host, &registration);
    runtime
        .present(
            session.target(),
            "embedded",
            Some(Viewport {
                x: 0,
                y: 0,
                width: 640,
                height: 480,
            }),
            &op(),
        )
        .unwrap();
    let restored = SoftwareRuntime::new(db);
    restored.install_host(host.clone());
    assert_eq!(restored.registrations().unwrap().len(), 1);
    assert_eq!(restored.sessions().unwrap()[0].state, "interrupted");
    assert_eq!(host.launches.load(Ordering::Acquire), 0);
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
    assert!(restored
        .resume(restored.sessions().unwrap()[0].target())
        .is_err());
}
#[test]
fn independent_release_restores_without_terminating_process_and_blocks_stale_targets() {
    let (_, runtime, host, registration) = setup(true);
    let session = attached(&runtime, &host, &registration);
    assert!(runtime
        .present(
            session.target(),
            "embedded",
            Some(Viewport {
                x: i32::MIN,
                y: 0,
                width: 640,
                height: 480
            }),
            &op()
        )
        .is_err());
    let embedded = runtime
        .present(
            session.target(),
            "embedded",
            Some(Viewport {
                x: 0,
                y: 0,
                width: 640,
                height: 480,
            }),
            &op(),
        )
        .unwrap();
    assert!(runtime.observe(session.target()).is_err());
    let released = runtime.release(embedded.target(), &op()).unwrap();
    assert_eq!(released.state, "released");
    assert_eq!(released.window.mode, "independent");
    assert_eq!(host.releases.load(Ordering::Acquire), 1);
    runtime
        .remove(&registration.id, registration.revision)
        .unwrap();
}

#[test]
fn release_receipt_uses_real_window_visibility_after_detaching() {
    let (_, runtime, host, registration) = setup(false);
    let session = attached(&runtime, &host, &registration);
    let embedded = runtime
        .present(
            session.target(),
            "embedded",
            Some(Viewport {
                x: 12,
                y: 25,
                width: 640,
                height: 480,
            }),
            &op(),
        )
        .unwrap();
    assert!(embedded.window.visible);
    // Tray hide between the last UI refresh and detaching.
    host.hidden.store(true, Ordering::Release);
    let id = op();
    let released = runtime.release(embedded.target(), &id).unwrap();
    assert_eq!(released.state, "released");
    assert!(!released.window.visible);
    assert_eq!(released.window.identity, embedded.window.identity);
    assert!(!runtime.sessions().unwrap()[0].window.visible);
    let receipt = runtime
        .history()
        .unwrap()
        .into_iter()
        .find(|item| item.operation_id == id)
        .unwrap();
    assert!(receipt.window_evidence.unwrap().matches(&released));
    runtime.release(embedded.target(), &id).unwrap();
    assert_eq!(host.releases.load(Ordering::Acquire), 1);
    assert_eq!(host.actions.load(Ordering::Acquire), 0);
}

#[test]
fn close_wechat_rejects_unrelated_software() {
    let (_, runtime, host, registration) = setup(true);
    let original = attached(&runtime, &host, &registration);
    assert_ne!(registration.config.adapter, "wechat");
    let error = runtime
        .present(original.target(), "close_wechat", None, &op())
        .unwrap_err();
    assert_eq!(error.code, "wechat_window_unavailable");
    assert_eq!(
        runtime.sessions().unwrap()[0].generation,
        original.generation
    );
}

#[test]
fn restart_reconnects_only_pinned_independent_windows_without_replaying_actions() {
    let (db, runtime, host, registration) = setup(true);
    let s = attached(&runtime, &host, &registration);
    let mut pins = runtime.checkpoint_windows("chat", &[s.id.clone()]).unwrap();
    assert!(!pins.to_string().contains("hwnd"));
    let mut old = s.target();
    runtime.shutdown().unwrap();
    for _ in 0..2 {
        let restored = SoftwareRuntime::new(db.clone());
        restored.install_host(host.clone());
        assert!(restored.chat_sessions("chat").unwrap().is_empty());
        assert!(restored.restore_windows("other", &pins).is_err());
        host.lost.store(true, Ordering::Release);
        assert!(restored.restore_windows("chat", &pins).is_err());
        host.lost.store(false, Ordering::Release);
        restored.restore_windows("chat", &pins).unwrap();
        restored.restore_windows("chat", &pins).unwrap();
        let current = restored.chat_target("chat", None, None).unwrap();
        assert_eq!(old.session_id, current.session_id);
        assert!(old.generation < current.generation);
        assert!(restored.ensure_ai_allowed(&old, "observe").is_err());
        assert!(restored.ensure_ai_allowed(&current, "observe").is_ok());
        assert_eq!(host.actions.load(Ordering::Acquire), 0);
        assert_eq!(host.launches.load(Ordering::Acquire), 0);
        pins = restored
            .checkpoint_windows("chat", &[current.session_id.clone()])
            .unwrap();
        old = current;
        restored.shutdown().unwrap();
    }
}

#[test]
fn explicit_stop_permissions_and_pid_reuse_invalidate_restart_pin() {
    for change in ["stop", "permissions", "start_time", "workspace", "embedded"] {
        let (db, runtime, host, registration) = setup(true);
        let s = attached(&runtime, &host, &registration);
        let pins = runtime.checkpoint_windows("chat", &[s.id.clone()]).unwrap();
        match change {
            "stop" => {
                runtime.stop(s.target()).unwrap();
            }
            "permissions" => {
                let mut config = registration.config.clone();
                config.allow_actions = false;
                runtime
                    .update(&registration.id, registration.revision, config)
                    .unwrap();
            }
            "start_time" => {
                runtime
                    .mutate(|inventory| {
                        inventory
                            .sessions
                            .get_mut(&s.id)
                            .unwrap()
                            .window
                            .identity
                            .process_started_at += 1;
                        Ok(())
                    })
                    .unwrap();
            }
            "workspace" => {
                db.conn().execute("INSERT INTO settings(key,value) VALUES('conversation_workspace:chat','other')",[]).unwrap();
            }
            "embedded" => {
                runtime
                    .mutate(|inventory| {
                        inventory.sessions.get_mut(&s.id).unwrap().window.mode = "embedded".into();
                        Ok(())
                    })
                    .unwrap();
            }
            _ => unreachable!(),
        }
        runtime.shutdown().unwrap();
        let restored = SoftwareRuntime::new(db);
        restored.install_host(host.clone());
        assert!(restored.restore_windows("chat", &pins).is_err(), "{change}");
        assert!(restored.chat_sessions("chat").unwrap().is_empty());
    }
}
