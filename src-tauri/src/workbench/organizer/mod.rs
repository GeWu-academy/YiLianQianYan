use super::{bridge, file, screens, trusted, LABEL};
use model::{digest, Bounds, Monitor, Snapshot};
use native::Reader;
#[cfg(test)]
pub(super) use native::{apply_icon_size, IconResize};
use planner::{Proposal, Rules};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Manager, State, Webview};
use tokio::sync::Mutex;
use yilian_backend::desktop_organizer::{SnapshotInfo, Store};

pub(crate) mod execution;
pub(crate) mod folders;
mod model;
mod native;
pub(crate) use native::surface_icons;
mod planner;

#[derive(Default)]
pub(crate) struct Organizer {
    reader: Reader,
    data: Mutex<Session>,
    generation: Arc<AtomicU64>,
    drop: folders::DropState,
}
impl Organizer {
    fn invalidate(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
    }
    fn epoch(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
}
#[derive(Default)]
struct Session {
    enabled_scope: Option<String>,
    ai_scope: Option<String>,
    usage_scope: Option<String>,
    latest: Option<Snapshot>,
}

struct Profile {
    active: String,
    key: String,
    path: PathBuf,
    store: Store,
}

#[derive(Serialize)]
struct Change {
    title: String,
    before: Option<model::Point>,
    after: Option<model::Point>,
}

#[derive(Serialize)]
pub(crate) struct Status {
    enabled: bool,
    captured_at: Option<u64>,
    saved_icons: Option<usize>,
    history: Vec<SnapshotInfo>,
    native_apply: bool,
    ole_drop: bool,
    ai_plan: bool,
    usage: bool,
}

#[derive(Serialize)]
pub(crate) struct Comparison {
    saved_at: u64,
    view_changed: bool,
    added: usize,
    missing: usize,
    moved: usize,
    changes: Vec<Change>,
}

fn main_window(view: &Webview) -> Result<(), String> {
    if !matches!(view.label(), "main" | "work-settings") {
        return Err("请从主窗口或设置中打开桌面整理。".into());
    }
    trusted(view)
}

async fn profile(app: &AppHandle) -> Result<Profile, String> {
    let active = bridge::scope(app).await?;
    let session = native::current_session()?;
    let account = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let legacy_key = digest(serde_json::to_vec(&(account, session, &active)).map_err(error)?);
    let key =
        digest(serde_json::to_vec(&(native::user_identity()?, session, &active)).map_err(error)?);
    let root = file(app, &active)?.with_file_name("organizer");
    let store = app
        .state::<crate::DesktopExit>()
        .backend
        .as_ref()
        .ok_or("本地后端不可用。")?
        .organizer();
    Ok(Profile {
        path: root.join(format!("{legacy_key}.json")),
        active,
        key,
        store,
    })
}

fn stored(path: &Path) -> Result<Option<Snapshot>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "保存的桌面快照无法读取。".into()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

impl Profile {
    fn history(&self) -> Result<Vec<SnapshotInfo>, String> {
        if let Some(old) = stored(&self.path)? {
            self.save(&old)?;
            fs::remove_file(&self.path).map_err(error)?;
        }
        self.store.history(&self.active, &self.key).map_err(error)
    }

    fn save(&self, snapshot: &Snapshot) -> Result<(), String> {
        self.store
            .save_snapshot(
                &self.active,
                &self.key,
                &serde_json::to_value(snapshot).map_err(error)?,
            )
            .map_err(error)
    }

    fn snapshot(&self, id: &str) -> Result<Snapshot, String> {
        let value = self
            .store
            .snapshot(&self.active, &self.key, id)
            .map_err(error)?;
        serde_json::from_value(value).map_err(error)
    }
}

fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

fn compare(previous: &Snapshot, current: &Snapshot) -> Comparison {
    let first: BTreeMap<_, _> = previous.view.icons.iter().map(|i| (&i.id, i)).collect();
    let second: BTreeMap<_, _> = current.view.icons.iter().map(|i| (&i.id, i)).collect();
    let mut changes = Vec::new();
    for (id, now) in &second {
        let before = first.get(id).map(|old| old.view);
        if before != Some(now.view) {
            changes.push(Change {
                title: now.title.clone(),
                before,
                after: Some(now.view),
            });
        }
    }
    for (id, old) in &first {
        if !second.contains_key(*id) {
            changes.push(Change {
                title: old.title.clone(),
                before: Some(old.view),
                after: None,
            });
        }
    }
    Comparison {
        saved_at: previous.captured_at,
        view_changed: previous.signature != current.signature,
        added: second.keys().filter(|id| !first.contains_key(*id)).count(),
        missing: first.keys().filter(|id| !second.contains_key(*id)).count(),
        moved: second
            .iter()
            .filter(|(id, now)| first.get(*id).is_some_and(|old| old.view != now.view))
            .count(),
        changes,
    }
}

impl Session {
    fn authorized(&self, key: &str) -> Result<(), String> {
        if self.enabled_scope.as_deref() == Some(key) {
            Ok(())
        } else {
            Err("请先为当前档案启用只读桌面整理。".into())
        }
    }
    fn current(&self, key: &str, id: &str) -> Result<&Snapshot, String> {
        self.authorized(key)?;
        self.latest
            .as_ref()
            .filter(|snapshot| snapshot.id == id)
            .ok_or_else(|| "快照已变更，请重新读取桌面。".into())
    }
    fn matches(&self, key: &str, signature: &str) -> Result<(), String> {
        self.authorized(key)?;
        if self
            .latest
            .as_ref()
            .is_some_and(|s| s.signature == signature)
        {
            Ok(())
        } else {
            Err("桌面视图已变更，请重新生成预览。".into())
        }
    }
}

#[tauri::command]
pub(crate) async fn desktop_organizer_status(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
) -> Result<Status, String> {
    main_window(&view)?;
    let profile = profile(&app).await?;
    let data = state.data.lock().await;
    let history = profile.history()?;
    Ok(Status {
        enabled: data.enabled_scope.as_deref() == Some(&profile.key),
        captured_at: history.first().map(|s| s.captured_at as u64),
        saved_icons: history.first().map(|s| s.icon_count),
        history,
        native_apply: true,
        ole_drop: folders::drop_enabled(),
        ai_plan: ai_enabled() || data.ai_scope.as_deref() == Some(&profile.key),
        usage: data.usage_scope.as_deref() == Some(&profile.key),
    })
}

#[tauri::command]
pub(crate) async fn desktop_organizer_set_read(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    enabled: bool,
) -> Result<(), String> {
    main_window(&view)?;
    let profile = profile(&app).await?;
    let mut data = state.data.lock().await;
    state.invalidate();
    data.enabled_scope = enabled.then(|| profile.key.clone());
    data.latest = None;
    if !enabled {
        profile
            .store
            .revoke(&profile.active, &profile.key)
            .map_err(error)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_organizer_collect(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
) -> Result<Snapshot, String> {
    main_window(&view)?;
    let initial = profile(&app).await?;
    state.data.lock().await.authorized(&initial.key)?;
    let (monitors, board) = geometry(&app)?;
    let epoch = state.epoch();
    let shell = state.reader.read(monitors, board).await?;
    if initial.key != profile(&app).await?.key || epoch != state.epoch() {
        return Err("档案、Windows 会话或读取权限已变更，请重新读取。".into());
    }
    let mut data = state.data.lock().await;
    data.authorized(&initial.key)?;
    let snapshot = Snapshot::capture(shell, &initial.key)?;
    data.latest = Some(snapshot.clone());
    Ok(snapshot)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_icon_size(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    size: Option<i32>,
    expected: Option<i32>,
) -> Result<i32, String> {
    main_window(&view)?;
    let resize = match (size, expected) {
        (None, None) => None,
        (Some(target @ (32 | 48 | 96)), Some(expected)) => {
            Some(native::IconResize::Exact { expected, target })
        }
        _ => return Err("请选择小图标、中等图标或大图标。".into()),
    };
    let parent = super::shell::parent(&app)
        .await?
        .ok_or("找不到 Windows 桌面")?;
    if resize.is_some() {
        let mut data = state.data.lock().await;
        state.invalidate();
        data.latest = None;
    }
    state
        .reader
        .submit(move || native::desktop_icon_size(parent, resize))
        .await
}

#[tauri::command]
pub(crate) async fn desktop_workbench_step_icon_size(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    steps: i32,
) -> Result<Option<i32>, String> {
    if view.label() != LABEL {
        return Err("请从 Windows 桌面调整图标大小".into());
    }
    trusted(&view)?;
    let (Some(board), false) = (app.get_webview_window(LABEL), steps == 0) else {
        return Ok(None);
    };
    let Some(parent) = super::shell::icon_wheel_parent(&board).await? else {
        return Ok(None);
    };
    {
        let mut data = state.data.lock().await;
        state.invalidate();
        data.latest = None;
    }
    state
        .reader
        .submit(move || {
            native::desktop_icon_size(parent, Some(native::IconResize::Step(steps.clamp(-16, 16))))
        })
        .await
        .map(Some)
}

fn geometry(app: &AppHandle) -> Result<(Vec<Monitor>, Option<usize>), String> {
    let monitors = screens(app)?
        .into_iter()
        .map(|screen| Monitor {
            id: screen.id,
            dpi: (96.0 * screen.scale).round() as u32,
            work_area: Bounds {
                x: screen.area.x,
                y: screen.area.y,
                width: screen.area.width as i32,
                height: screen.area.height as i32,
            },
        })
        .collect();
    let board = app
        .get_webview_window(LABEL)
        .map(|win| win.hwnd().map(|handle| handle.0 as usize))
        .transpose()
        .map_err(|e| e.to_string())?;
    Ok((monitors, board))
}

#[tauri::command]
pub(crate) async fn desktop_organizer_preview(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    snapshot_id: String,
    mut rules: Rules,
) -> Result<Proposal, String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let data = state.data.lock().await;
    let snapshot = data.current(&owner.key, &snapshot_id)?.clone();
    if matches!(rules.strategy, planner::Strategy::ByUsage) {
        if data.usage_scope.as_deref() != Some(&owner.key) {
            return Err("请先开启本次使用记录。".into());
        }
        rules.recent = owner
            .store
            .recent_file_opens(&owner.active, &owner.key)
            .map_err(error)?;
        if rules.recent.is_empty() {
            return Err("还没有在忆涟格子中打开的项目记录。".into());
        }
    }
    if model::millis().saturating_sub(snapshot.captured_at) > 120_000 {
        return Err("桌面快照已超时，请重新读取。".into());
    }
    drop(data);
    let proposal = tauri::async_runtime::spawn_blocking(move || planner::plan(&snapshot, rules))
        .await
        .map_err(|e| e.to_string())??;
    if profile(&app).await?.key != owner.key {
        return Err("档案或 Windows 会话已切换，请重新读取。".into());
    }
    let data = state.data.lock().await;
    data.current(&owner.key, &snapshot_id)?;
    owner
        .store
        .save_proposal(
            &owner.active,
            &owner.key,
            &serde_json::to_value(&proposal).map_err(error)?,
        )
        .map_err(error)?;
    Ok(proposal)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_save(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    snapshot_id: String,
) -> Result<(), String> {
    main_window(&view)?;
    let profile = profile(&app).await?;
    let data = state.data.lock().await;
    profile.save(data.current(&profile.key, &snapshot_id)?)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_compare(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    snapshot_id: String,
    baseline_id: Option<String>,
) -> Result<Comparison, String> {
    main_window(&view)?;
    let profile = profile(&app).await?;
    let data = state.data.lock().await;
    let current = data.current(&profile.key, &snapshot_id)?;
    let baseline_id = match baseline_id {
        Some(id) => id,
        None => profile
            .history()?
            .first()
            .ok_or("请先保存一份桌面快照。")?
            .id
            .clone(),
    };
    let baseline = profile.snapshot(&baseline_id)?;
    Ok(compare(&baseline, current))
}

#[tauri::command]
pub(crate) async fn desktop_organizer_export(
    view: Webview,
    app: AppHandle,
    snapshot_id: String,
) -> Result<Snapshot, String> {
    main_window(&view)?;
    profile(&app).await?.snapshot(&snapshot_id)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_clear(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
) -> Result<(), String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let mut data = state.data.lock().await;
    owner.history()?;
    owner
        .store
        .clear(&owner.active, &owner.key)
        .map_err(error)?;
    state.invalidate();
    data.latest = None;
    Ok(())
}

fn ai_enabled() -> bool {
    std::env::var("YILIAN_DESKTOP_ORGANIZER_AI_PLAN").as_deref() == Ok("1")
}

#[tauri::command]
pub(crate) async fn desktop_organizer_preferences(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    ai: Option<bool>,
    usage: Option<bool>,
) -> Result<(), String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let mut data = state.data.lock().await;
    if let Some(enabled) = ai {
        data.ai_scope = enabled.then(|| owner.key.clone());
    }
    if let Some(enabled) = usage {
        data.usage_scope = enabled.then_some(owner.key);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_organizer_suggest(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    snapshot_id: String,
    include_names: bool,
) -> Result<Vec<yilian_backend::desktop_organizer::Suggestion>, String> {
    main_window(&view)?;
    let owner = profile(&app).await?;
    let snapshot = {
        let data = state.data.lock().await;
        if !ai_enabled() && data.ai_scope.as_deref() != Some(&owner.key) {
            return Err("桌面 AI 建议尚未启用。".into());
        }
        data.current(&owner.key, &snapshot_id)?.clone()
    };
    let icons = snapshot
        .view
        .icons
        .iter()
        .filter(|icon| icon.category != model::Category::Shell)
        .take(100)
        .collect::<Vec<_>>();
    let items = icons
        .iter()
        .enumerate()
        .map(
            |(i, icon)| yilian_backend::desktop_organizer::SuggestionInput {
                id: i.to_string(),
                kind: serde_json::to_value(icon.category)
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_owned))
                    .unwrap_or_else(|| "other".into()),
                label: include_names.then(|| icon.title.chars().take(100).collect()),
            },
        )
        .collect();
    let mut suggestions = owner.store.suggest(&owner.active, items).await?;
    if profile(&app).await?.key != owner.key {
        return Err("资料档案已切换。".into());
    }
    let data = state.data.lock().await;
    if !ai_enabled() && data.ai_scope.as_deref() != Some(&owner.key) {
        return Err("已关闭 AI 建议。".into());
    }
    data.current(&owner.key, &snapshot_id)?;
    for item in &mut suggestions {
        let index = item.id.parse::<usize>().map_err(error)?;
        item.id
            .clone_from(&icons.get(index).ok_or("模型建议索引超出范围。")?.id);
    }
    Ok(suggestions)
}

#[tauri::command]
pub(crate) async fn desktop_organizer_occupancy(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
) -> Result<Vec<Bounds>, String> {
    trusted(&view)?;
    let owner = profile(&app).await?;
    state.data.lock().await.authorized(&owner.key)?;
    let generation = state.epoch();
    let (monitors, board) = geometry(&app)?;
    let shell = state.reader.read(monitors, board).await?;
    if owner.key != profile(&app).await?.key || generation != state.epoch() {
        return Err("档案或读取授权已切换。".into());
    }
    if !shell.projection_valid || shell.spacing.x <= 0 || shell.spacing.y <= 0 {
        return Err("当前显示环境无法对齐 Explorer 图标占位。".into());
    }
    Ok(shell
        .icons
        .iter()
        .map(|icon| Bounds::at(icon.screen, shell.spacing))
        .collect())
}
