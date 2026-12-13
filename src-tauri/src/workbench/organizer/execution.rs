use super::{
    error, geometry, main_window,
    model::{millis, Snapshot},
    native,
    planner::{self, Proposal, Rules},
    profile, Organizer, Profile,
};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, State, Webview};
use windows::{
    core::HSTRING,
    Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONQUESTION, MB_YESNO,
    },
};
use yilian_backend::desktop_organizer::{Grant, Operation, ResultState};

fn proposal(owner: &Profile, id: &str) -> Result<Proposal, String> {
    let value = owner
        .store
        .proposal(&owner.active, &owner.key, id)
        .map_err(error)?;
    serde_json::from_value(value).map_err(error)
}

async fn confirm_native(app: &AppHandle, view: &Webview, plan: &Proposal) -> Result<bool, String> {
    let detail = if let Some(sort) = &plan.shell_sort {
        format!("在整张 Windows 桌面应用「{}」？Explorer 将决定全部 {} 个图标的位置。原排序规则将保存，可在操作记录中撤销。", sort.label, sort.affected)
    } else {
        format!(
            "应用刚刚预览的方案，将调整 {} 个 Explorer 桌面图标的位置。当前坐标将保存以供恢复。",
            plan.moved
        )
    };
    let window = view.window();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = window.hwnd().map_err(error).map(|hwnd| {
            let title = HSTRING::from("忆涟千言 · 应用桌面整理方案");
            let content = HSTRING::from(detail);
            unsafe {
                MessageBoxW(
                    Some(hwnd),
                    &content,
                    &title,
                    MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
                ) == IDYES
            }
        });
        let _ = sender.send(result);
    })
    .map_err(error)?;
    receiver.await.map_err(error)?
}

fn finish(
    owner: &Profile,
    operation: &str,
    state: ResultState,
    receipt: Value,
) -> Result<Value, String> {
    owner
        .store
        .finish(&owner.active, &owner.key, operation, state, &receipt)
        .map_err(error)?;
    Ok(json!({"operation_id":operation, "status":state, "receipt":receipt}))
}

fn readback(
    plan: &Proposal,
    observed: &Snapshot,
    source: &str,
    shell_error: Option<String>,
) -> (ResultState, Value) {
    if let Some(sort) = &plan.shell_sort {
        let (status, message) = match &observed.view.sort_columns {
            Some(columns) if *columns == sort.after && observed.view.auto_arrange == Some(true) => {
                (
                    ResultState::Succeeded,
                    "已读回 Windows 排序列，顺序和方向均与预览一致。",
                )
            }
            Some(columns) if *columns == sort.before => {
                (ResultState::Failed, "Windows 排序规则仍为原设置。")
            }
            Some(_) => (ResultState::Partial, "Windows 读回的排序规则与预览不同。"),
            None => (ResultState::Uncertain, "暂时无法读回 Windows 排序列。"),
        };
        return (
            status,
            json!({"message":message,"source_snapshot_id":source,"readback_snapshot_id":observed.id,
            "sort_before":sort.before,"sort_target":sort.after,"sort_readback":observed.view.sort_columns,"shell_warning":shell_error}),
        );
    }
    let positions: std::collections::BTreeMap<_, _> = observed
        .view
        .icons
        .iter()
        .map(|icon| (&icon.id, icon.screen))
        .collect();
    let mut verified = 0;
    let mut displaced = 0;
    let mut missing = 0;
    let mut items = Vec::new();
    for item in &plan.entries {
        let actual = positions.get(&item.id).copied();
        // Include every requested move, plus discrepancies on icons meant to stay still.
        if item.before == item.after && actual == Some(item.before) {
            continue;
        }
        let status = match actual {
            Some(position) if position == item.after => {
                verified += 1;
                "verified"
            }
            Some(position) if position == item.before => "unchanged",
            Some(_) => {
                displaced += 1;
                "different"
            }
            None => {
                missing += 1;
                "missing"
            }
        };
        items.push(json!({"id":item.id,"title":item.title,"before":item.before,"target":item.after,"actual":actual,"status":status}));
    }
    let state = if verified == items.len() {
        ResultState::Succeeded
    } else if verified + displaced > 0 {
        ResultState::Partial
    } else if missing > 0 {
        ResultState::Uncertain
    } else {
        ResultState::Failed
    };
    (
        state,
        json!({"verified":verified,"unresolved":items.len()-verified,"items":items,"source_snapshot_id":source,
        "readback_snapshot_id":observed.id,"shell_warning":shell_error}),
    )
}

pub(super) trait LayoutView {
    fn snapshot(&self, scope: &str) -> Result<Snapshot, String>;
    fn apply_layout(&self, plan: &Proposal) -> Result<(), String>;
}

fn execute_authorized<V: LayoutView>(
    owner: &Profile,
    grant: &Grant,
    read: impl Fn() -> Result<V, String>,
    enabled: impl Fn() -> bool,
) -> Result<Value, String> {
    let id = &grant.operation_id;
    let plan: Proposal = serde_json::from_value(
        owner
            .store
            .consume(&owner.active, &owner.key, grant, millis() as i64)
            .map_err(error)?,
    )
    .map_err(error)?;
    let shell = match read() {
        Ok(view) => view,
        Err(message) => return finish(owner, id, ResultState::Stale, json!({"message":message})),
    };
    let mut source = shell.snapshot(&owner.key)?;
    let compatible = if let Some(sort) = &plan.shell_sort {
        source.view.auto_arrange == Some(true)
            && source.view.sort_columns.as_ref() == Some(&sort.before)
    } else {
        source.view.auto_arrange == Some(false) && source.view.projection_valid
    };
    if plan.blocked
        || source.signature != plan.signature
        || !compatible
        || millis() >= plan.expires_at
    {
        return finish(
            owner,
            id,
            ResultState::Stale,
            json!({"message":"桌面状态已变化，请重新生成预览。"}),
        );
    }
    source.id.clone_from(&plan.snapshot_id);
    if owner.snapshot(&source.id).is_err() {
        owner.save(&source)?;
    }
    let write = owner
        .store
        .with_active_profile(&owner.active, || {
            enabled().then(|| shell.apply_layout(&plan))
        })
        .map_err(error)?;
    let Some(write) = write else {
        return finish(
            owner,
            id,
            ResultState::Cancelled,
            json!({"message":"授权已撤销、等待超时或会话已锁定。"}),
        );
    };
    let observed = match read().and_then(|shell| shell.snapshot(&owner.key)) {
        Ok(snapshot)
            if snapshot.view.shell_window == source.view.shell_window
                && snapshot.view.explorer_pid == source.view.explorer_pid
                && (plan.shell_sort.is_some()
                    || (snapshot.view.projection_valid
                        && snapshot.view.view_origin == source.view.view_origin
                        && snapshot.view.monitors == source.view.monitors)) =>
        {
            snapshot
        }
        _ => {
            return finish(
                owner,
                id,
                ResultState::Uncertain,
                json!({"message":"Explorer 写入后的状态尚未确认，请先读回。","source_snapshot_id":source.id}),
            )
        }
    };
    owner.save(&observed)?;
    let (status, receipt) = readback(&plan, &observed, &source.id, write.err());
    finish(owner, id, status, receipt)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_apply(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    proposal_id: String,
) -> Result<Value, String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let (epoch, plan) = {
        let session = state.data.lock().await;
        let plan = proposal(&owner, &proposal_id)?;
        session.matches(&owner.key, &plan.signature)?;
        if plan.blocked
            || (plan.moved == 0 && plan.shell_sort.is_none())
            || millis() >= plan.expires_at
        {
            return Err("当前方案无法应用，请检查 Explorer 自动排列并重新生成预览。".into());
        }
        (state.epoch(), plan)
    };
    if !confirm_native(&app, &view, &plan).await? {
        return Ok(json!({"status":"cancelled"}));
    }
    if profile(&app).await?.key != owner.key || state.epoch() != epoch {
        return Err("档案或权限已切换，请重新预览。".into());
    }
    let (monitors, board) = geometry(&app)?;
    let grant = {
        let session = state.data.lock().await;
        session.matches(&owner.key, &plan.signature)?;
        if state.epoch() != epoch {
            return Err("读取授权已变更。".into());
        }
        owner
            .store
            .authorize(&owner.active, &owner.key, &proposal_id, millis() as i64)
            .map_err(error)?
    };
    let result_id = grant.operation_id.clone();
    let fallback = owner.store.clone();
    let scope = (owner.active.clone(), owner.key.clone());
    let generation = state.generation.clone();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
    let result = state
        .reader
        .submit(move || {
            execute_authorized(
                &owner,
                &grant,
                || native::read_desktop(monitors.clone(), board),
                || {
                    generation.load(Ordering::Acquire) == epoch
                        && std::time::Instant::now() < deadline
                        && !super::super::platform::locked()
                },
            )
        })
        .await;
    match result {
        Ok(result) => Ok(result),
        Err(message) => {
            let receipt = json!({"message":message,"source_snapshot_id":plan.snapshot_id});
            let status = fallback
                .interrupt(&scope.0, &scope.1, &result_id, &receipt)
                .map_err(error)?;
            Ok(json!({"operation_id":result_id,"status":status,"receipt":receipt}))
        }
    }
}

#[tauri::command]
pub(crate) async fn desktop_organizer_operations(
    view: Webview,
    app: AppHandle,
) -> Result<Vec<Operation>, String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    owner
        .store
        .operations(&owner.active, &owner.key)
        .map_err(error)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_restore(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    current_id: String,
    baseline_id: String,
    rules: Rules,
) -> Result<Proposal, String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let session = state.data.lock().await;
    let current = session.current(&owner.key, &current_id)?;
    let baseline = owner.snapshot(&baseline_id)?;
    let plan = planner::restore(current, &baseline, rules)?;
    owner
        .store
        .save_proposal(
            &owner.active,
            &owner.key,
            &serde_json::to_value(&plan).map_err(error)?,
        )
        .map_err(error)?;
    Ok(plan)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_reconcile(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    operation_id: String,
) -> Result<Value, String> {
    let observed = super::desktop_organizer_collect(view, app.clone(), state).await?;
    let owner = profile(&app).await?;
    let operation = owner
        .store
        .operations(&owner.active, &owner.key)
        .map_err(error)?
        .into_iter()
        .find(|op| op.id == operation_id && op.status == "uncertain")
        .ok_or("此操作已确认或不存在。")?;
    let plan = proposal(&owner, &operation.proposal_id)?;
    if plan.shell_sort.is_none() && !observed.view.projection_valid {
        return Err("当前 DPI 条件下无法确认位置。".into());
    }
    let source = owner.snapshot(&plan.snapshot_id)?;
    if plan.shell_sort.is_none()
        && (observed.view.view_origin != source.view.view_origin
            || observed.view.monitors != source.view.monitors)
    {
        return Err("当前显示环境与原操作不同，请恢复显示配置后重新读回。".into());
    }
    owner.save(&observed)?;
    let (status, receipt) = readback(&plan, &observed, &plan.snapshot_id, None);
    finish(&owner, &operation.id, status, receipt)
}

#[cfg(test)]
#[path = "execution_roundtrip.rs"]
mod roundtrip;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readback_distinguishes_partial_success_and_missing_items() {
        let mut plan: Proposal=serde_json::from_value(json!({
            "id":"plan","snapshot_id":"before","signature":"view","created_at":1,"expires_at":2,
            "moved":2,"unchanged":0,"warnings":[],"blocked":false,"entries":[
                {"id":"a","title":"A","before":{"x":0,"y":0},"after":{"x":100,"y":0},"reason":"manual"},
                {"id":"b","title":"B","before":{"x":0,"y":100},"after":{"x":100,"y":100},"reason":"manual"}
            ]
        })).unwrap();
        let mut observed:Snapshot=serde_json::from_value(json!({
            "id":"after","captured_at":3,"signature":"new","view":{
                "explorer_pid":7,"shell_window":1,"session":2,"view_origin":{"x":0,"y":0},
                "projection_valid":true,"spacing":{"x":100,"y":100},"auto_arrange":false,"snap_to_grid":true,
                "monitors":[],"reserved":[],"icons":[
                    {"id":"a","title":"A","category":"document","view":{"x":100,"y":0},"screen":{"x":100,"y":0}}
                ]
            }
        })).unwrap();
        let (status, receipt) = readback(
            &plan,
            &observed,
            "before",
            Some("partial Shell result".into()),
        );
        assert_eq!(status, ResultState::Partial);
        assert_eq!(receipt["verified"], 1);
        assert_eq!(receipt["items"][1]["status"], "missing");
        plan.entries[0].after = plan.entries[0].before;
        assert_eq!(
            readback(&plan, &observed, "before", None).1["items"][0]["status"],
            "different"
        );
        observed.view.icons.clear();
        assert_eq!(
            readback(&plan, &observed, "before", None).0,
            ResultState::Uncertain
        );
    }
}
