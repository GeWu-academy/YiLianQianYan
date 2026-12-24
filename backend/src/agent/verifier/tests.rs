use super::*;
use crate::tools::trait_def::ToolResult;

fn verifier() -> DefaultVerifier {
    DefaultVerifier::new(std::env::temp_dir().to_str().unwrap_or("."))
}

fn args(s: &str) -> serde_json::Value {
    serde_json::from_str(s).unwrap_or(serde_json::Value::Null)
}

#[tokio::test]
async fn write_file_verified_success() {
    let path = std::env::temp_dir().join(format!("yilian-ver-ok-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, "YiLian verification success").unwrap();
    let a = serde_json::json!({ "path": path.display().to_string(), "content": "YiLian verification success" });
    let r = verifier()
        .verify("write_file", &a, &ToolResult::success("ok"))
        .await;
    assert!(r.success, "reason: {}", r.reason);
    assert!(!r.should_replan);
    std::fs::remove_file(&path).ok();
}

#[tokio::test]
async fn write_file_ok_but_missing_fails() {
    // ToolResult.ok = true, but the target file does not exist.
    let a = args(r#"{"path": "C:/definitely/not/here-yilian.txt", "content": "x"}"#);
    let r = verifier()
        .verify("write_file", &a, &ToolResult::success("ok"))
        .await;
    assert!(!r.success);
    assert!(r.should_replan);
}

#[tokio::test]
async fn write_file_content_mismatch_fails() {
    let path =
        std::env::temp_dir().join(format!("yilian-ver-mismatch-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, "different content").unwrap();
    let a = serde_json::json!({ "path": path.display().to_string(), "content": "expected text" });
    let r = verifier()
        .verify("write_file", &a, &ToolResult::success("ok"))
        .await;
    assert!(!r.success);
    assert!(r.should_replan);
    std::fs::remove_file(&path).ok();
}

#[tokio::test]
async fn edit_file_replacement_present_succeeds() {
    let path = std::env::temp_dir().join(format!("yilian-ver-edit-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, "hello new text world").unwrap();
    let a = serde_json::json!({ "path": path.display().to_string(), "find": "old", "replace": "new text" });
    let r = verifier()
        .verify("edit_file", &a, &ToolResult::success("ok"))
        .await;
    assert!(r.success, "reason: {}", r.reason);
    std::fs::remove_file(&path).ok();
}

#[tokio::test]
async fn unknown_tool_default_verifier_no_panic() {
    // ok → success
    let ok = verifier()
        .verify("some_tool", &args("{}"), &ToolResult::success("ok"))
        .await;
    assert!(ok.success);
    // not ok → failure + replan
    let fail = verifier()
        .verify("some_tool", &args("{}"), &ToolResult::error("boom"))
        .await;
    assert!(!fail.success);
    assert!(fail.should_replan);
}

#[tokio::test]
async fn structured_gui_tools_report_their_built_in_foreground_verification() {
    let result = verifier()
        .verify(
            "open_application",
            &serde_json::json!({"application": "QQ"}),
            &ToolResult::success("QQ窗口已显示在桌面前台"),
        )
        .await;

    assert!(result.success);
    assert!(result.reason.contains("可见且位于桌面前台"));
}

#[test]
fn chat_web_preview_requires_a_saved_snapshot_and_does_not_claim_a_visible_window() {
    let proof = serde_json::json!({"verification_scope":"chat_web_preview","state":"verified","resource_id":"preview","output_ref":{"id":"local","preview_available":true}});
    let good = ToolResult::success_with_structured("preview", Some(proof.clone()));
    let verified = verifier().verify_open_url(&serde_json::Value::Null, &good);
    assert!(verified.success);
    assert!(verified.reason.contains("预览"));
    let failed = ToolResult::error("unavailable").with_structured(Some(proof.clone()));
    let blocked = verifier().verify_open_url(&serde_json::Value::Null, &failed);
    assert!(!blocked.success);
    assert!(!blocked.reason.contains("前台"));
    let mut missing = proof;
    missing["output_ref"] = serde_json::Value::Null;
    assert!(
        !verifier()
            .verify_open_url(
                &serde_json::Value::Null,
                &ToolResult::success_with_structured("preview", Some(missing))
            )
            .success
    );
}

#[tokio::test]
async fn native_open_url_requires_real_host_identity_and_preserves_unknown() {
    let proof = serde_json::json!({"native_browser":true,"state":"verified","browser":{"tab":{
        "session_id":"native-session","tab_id":"native-tab","navigation_id":1,"url":"http://localhost:3000/","mode":"embedded"
    }}});
    let verified = verifier()
        .verify(
            "open_url",
            &serde_json::json!({"url":"http://localhost:3000/"}),
            &ToolResult::success_with_structured("native tab observed", Some(proof.clone())),
        )
        .await;
    assert!(verified.success);
    assert!(!verified.reason.contains("foreground"));
    for field in ["session_id", "tab_id", "navigation_id", "url", "mode"] {
        let mut incomplete = proof.clone();
        incomplete["browser"]["tab"]
            .as_object_mut()
            .unwrap()
            .remove(field);
        assert!(
            !verifier()
                .verify(
                    "open_url",
                    &serde_json::json!({}),
                    &ToolResult::success_with_structured("missing evidence", Some(incomplete))
                )
                .await
                .success
        );
    }
    let mut unknown = proof;
    unknown["state"] = serde_json::json!("result_unknown");
    assert!(
        !verifier()
            .verify(
                "open_url",
                &serde_json::json!({}),
                &ToolResult::success_with_structured("late callback", Some(unknown))
            )
            .await
            .success
    );
}

#[tokio::test]
async fn verifier_degrades_gracefully_on_weird_input() {
    // Directory path: exists but no text preview — no panic, explicit failure.
    let dir = std::env::temp_dir();
    let a = serde_json::json!({ "path": dir.display().to_string(), "content": "x" });
    let r = verifier()
        .verify("write_file", &a, &ToolResult::success("ok"))
        .await;
    assert!(!r.success); // cannot confirm content → failure, not a false success
}

#[tokio::test]
async fn process_kill_running_process_fails() {
    // Kill on our own (running) pid → "仍在运行" → failure.
    let pid = std::process::id();
    let a = args(&format!(r#"{{"action": "kill", "pid": {}}}"#, pid));
    let r = verifier()
        .verify("process", &a, &ToolResult::success("ok"))
        .await;
    assert!(!r.success);
    assert!(r.should_replan);
}

#[tokio::test]
async fn process_kill_missing_pid_fails() {
    let a = args(r#"{"action": "kill"}"#);
    let r = verifier()
        .verify("process", &a, &ToolResult::success("ok"))
        .await;
    assert!(!r.success);
}

#[test]
fn replan_message_is_actionable() {
    let m = replan_message("write_file", "目标文件不存在", "父目录不存在");
    assert!(m.contains("验证失败"));
    assert!(m.contains("重新规划"));
    assert!(m.contains("父目录不存在"));
}

#[tokio::test]
async fn software_verification_requires_native_evidence_and_preserves_unknown() {
    let plain = verifier()
        .verify(
            "software_control",
            &serde_json::json!({}),
            &ToolResult::success("Invocation returned"),
        )
        .await;
    assert!(!plain.success);
    let unknown = ToolResult::success_with_structured(
        "Dispatch returned",
        Some(serde_json::json!({
            "state":"result_unknown", "verification_scope":"software_window_interaction", "operation_id":"retained"
        })),
    );
    assert!(
        !verifier()
            .verify("software_control", &serde_json::json!({}), &unknown)
            .await
            .success
    );
    let exact = ToolResult::success_with_structured(
        "Focused exact control",
        Some(serde_json::json!({
            "state":"verified", "verification_scope":"software_window_interaction",
            "software":{"session":{"id":"controlled", "window":{"identity":{"process_started_at":"134000000000000001"}}}}
        })),
    );
    assert!(
        verifier()
            .verify("software_control", &serde_json::json!({}), &exact)
            .await
            .success
    );
}
