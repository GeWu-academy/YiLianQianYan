#[cfg(windows)]
mod placement;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};
use tauri::{
    AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

const MODULES: &[(&str, &str)] = &[
    ("chat", "对话"),
    ("workspaces", "空间"),
    ("knowledge", "资料库"),
    ("memory", "记忆"),
    ("settings", "设置"),
    ("logs", "日志"),
    ("agents", "智能体"),
    ("automations", "定时任务"),
    ("capabilities", "能力"),
    ("connectors", "画布"),
    ("task-world", "任务画布"),
    ("system", "监控"),
];

fn module(id: &str) -> Option<(&'static str, &'static str)> {
    MODULES.iter().copied().find(|(key, _)| *key == id)
}

fn window_module(label: &str) -> Option<(&'static str, &'static str)> {
    module(label.strip_prefix("work-")?)
}

#[derive(Clone, Serialize)]
pub(crate) struct Navigation {
    route: String,
    state: Option<Value>,
}

#[derive(Default)]
pub(crate) struct DesktopWindows {
    open: tokio::sync::Mutex<()>,
    pending: Mutex<HashMap<String, Navigation>>,
}

pub(crate) fn trusted_module(view: &Webview, expected: &str) -> Result<(), String> {
    if window_module(view.label()).map(|m| m.0) != Some(expected) {
        return Err("此命令需要指定的工作窗口".into());
    }
    crate::browser::trusted_app_origin(view)?;
    let url = view.url().map_err(err)?;
    if url.path().trim_start_matches('/').split('/').next() != Some(expected) {
        return Err("工作窗口与功能页不匹配".into());
    }
    Ok(())
}

pub(crate) fn trusted_session(view: &Webview) -> Result<(), String> {
    match window_module(view.label()) {
        Some((id, _)) => trusted_module(view, id),
        None => crate::browser::trusted_caller(view),
    }
}

fn trusted_shell(view: &Webview) -> Result<(), String> {
    if view.label() != "main" && window_module(view.label()).is_none() {
        return Err("请在主桌面或工作窗口操作".into());
    }
    crate::browser::trusted_app_origin(view)
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(windows)]
fn display_request(enabled: bool) -> windows::Win32::System::Power::EXECUTION_STATE {
    use windows::Win32::System::Power::{ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    if enabled {
        ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
    } else {
        ES_CONTINUOUS
    }
}

#[cfg(windows)]
#[tauri::command]
pub(crate) async fn desktop_keep_screen_awake(view: Webview, enabled: bool) -> Result<(), String> {
    use windows::Win32::System::Power::SetThreadExecutionState;
    if view.label() != "main" {
        return Err("仅主窗口可更改屏幕常亮状态".into());
    }
    crate::browser::trusted_app_origin(&view)?;
    // The request belongs to the calling thread. Both transitions must use
    // the same long-lived UI thread, never a transient async worker.
    let (send, received) = tokio::sync::oneshot::channel();
    view.run_on_main_thread(move || {
        let previous = unsafe { SetThreadExecutionState(display_request(enabled)) };
        let _ = send.send(previous.0 != 0);
    })
    .map_err(err)?;
    if !received.await.map_err(err)? {
        return Err("Windows 未能应用屏幕常亮设置".into());
    }
    Ok(())
}

fn destination(route: &str) -> Result<Option<(&'static str, &'static str)>, String> {
    let path = route.split(['?', '#']).next().unwrap_or_default();
    if !path.starts_with('/')
        || path.contains("//")
        || path.contains('\\')
        || route.chars().any(char::is_control)
    {
        return Err("需要有效的应用内路径".into());
    }
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2f")
        || lower.contains("%5c")
        || lower
            .split('/')
            .any(|part| matches!(part.replace("%2e", ".").as_str(), "." | ".."))
    {
        return Err("需要有效的应用内路径".into());
    }
    let head = path[1..].split('/').next().unwrap_or_default();
    if let Some(module) = module(head) {
        return Ok(Some(module));
    }
    match head {
        "" | "desktop" | "browser" | "software" | "more" | "account" | "setup" | "tasks"
        | "sync" | "privacy" | "channels" | "today" | "proactive"
            if path != "/browser/window" =>
        {
            Ok(None)
        }
        _ => Err("未登记的桌面入口".into()),
    }
}

pub(crate) fn focus(win: &WebviewWindow) -> Result<(), String> {
    if win.is_minimized().map_err(err)? {
        win.unminimize().map_err(err)?;
    }
    win.show().map_err(err)?;
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::HWND,
            UI::{
                Input::KeyboardAndMouse::SetActiveWindow, WindowsAndMessaging::SetForegroundWindow,
            },
        };
        let handle = win.hwnd().map_err(err)?.0 as usize;
        let target = win.clone();
        win.run_on_main_thread(move || {
            // Activate the top-level window on its owning input thread, then give
            // keyboard focus to its WebView2 controller.
            let hwnd = HWND(handle as _);
            unsafe {
                let _ = SetForegroundWindow(hwnd);
                let _ = SetActiveWindow(hwnd);
            }
            if let Err(error) = target.as_ref().set_focus() {
                tracing::warn!(%error, "Could not focus work window content");
            }
        })
        .map_err(err)
    }
    #[cfg(not(windows))]
    win.set_focus().map_err(err)
}

fn signal(app: &AppHandle) {
    let _ = app.emit("desktop-windows:changed", ());
}

fn queue(app: &AppHandle, label: &str, nav: Navigation) {
    app.state::<DesktopWindows>()
        .pending
        .lock()
        .unwrap()
        .insert(label.to_owned(), nav);
    let _ = app.emit_to(label, "desktop-windows:navigate", ());
}

#[cfg(windows)]
pub(crate) fn show_calendar_task(app: &AppHandle, route: String) -> Result<(), String> {
    crate::show_main(app)?;
    queue(app, "main", Navigation { route, state: None });
    Ok(())
}

pub(crate) fn show_desktop_panel(app: &AppHandle, panel: &str) -> Result<(), String> {
    let route = match panel {
        "software" => "/software".to_owned(),
        "widgets" | "icons" | "folders" | "theme" => format!("/desktop?panel={panel}"),
        _ => return Err("未知的桌面设置页".into()),
    };
    crate::show_main(app)?;
    queue(app, "main", Navigation { route, state: None });
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_window_navigation(
    view: Webview,
    app: AppHandle,
) -> Result<Option<Navigation>, String> {
    trusted_shell(&view)?;
    let nav = app
        .state::<DesktopWindows>()
        .pending
        .lock()
        .unwrap()
        .remove(view.label());
    Ok(nav)
}

#[tauri::command]
pub(crate) async fn desktop_window_open(
    view: Webview,
    app: AppHandle,
    route: String,
    state: Option<Value>,
) -> Result<(), String> {
    trusted_shell(&view)?;
    let windows = app.state::<DesktopWindows>();
    let _opening = windows.open.lock().await;
    let validated = destination(&route)?;
    // Routes from the main shell, including desktop shortcuts, share its WebView.
    let Some((id, title)) = validated.filter(|_| view.label() != "main") else {
        crate::show_main(&app)?;
        queue(&app, "main", Navigation { route, state });
        return Ok(());
    };
    let label = format!("work-{id}");
    if let Some(win) = app.get_webview_window(&label) {
        focus(&win)?;
        if route != format!("/{id}") || state.is_some() {
            queue(&app, &label, Navigation { route, state });
        }
        signal(&app);
        return Ok(());
    }
    // Keep SPA state off the URL. The first listener consumes it even if the
    // WebView completed startup before build() returned to this thread.
    let initial = route.trim_start_matches('/');
    let origin = view.url().map_err(err)?;
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(initial.into()))
        .title(format!("{title} · 忆涟千言"))
        .inner_size(1100.0, 760.0)
        .min_inner_size(640.0, 480.0)
        .resizable(true)
        .visible(false)
        .skip_taskbar(false)
        .disable_drag_drop_handler()
        .on_navigation(move |next| {
            next.scheme() == origin.scheme()
                && next.host_str() == origin.host_str()
                && next.port() == origin.port()
        });
    #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
    let builder = builder.data_directory(
        crate::browser::fixture_root()
            .ok_or("缺少测试资料目录")?
            .join("main-webview"),
    );
    let win = builder.build().map_err(err)?;
    #[cfg(windows)]
    if let Err(error) = placement::restore(&win, id) {
        tracing::warn!(%error, module=id, "Could not restore work window position");
    }
    if state.is_some() {
        queue(&app, &label, Navigation { route, state });
    }
    focus(&win)?;
    signal(&app);
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct WindowInfo {
    module: &'static str,
    label: String,
    title: &'static str,
    focused: bool,
    minimized: bool,
}
#[tauri::command]
pub(crate) async fn desktop_windows_list(
    view: Webview,
    app: AppHandle,
) -> Result<Vec<WindowInfo>, String> {
    trusted_shell(&view)?;
    Ok(MODULES
        .iter()
        .filter_map(|&(id, title)| {
            let label = format!("work-{id}");
            let win = app.get_webview_window(&label)?;
            Some(WindowInfo {
                module: id,
                label,
                title,
                focused: win.is_focused().ok()?,
                minimized: win.is_minimized().ok()?,
            })
        })
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum WindowAction {
    Focus,
    Minimize,
    Close,
}

#[tauri::command]
pub(crate) async fn desktop_window_control(
    view: Webview,
    app: AppHandle,
    module_id: String,
    action: WindowAction,
) -> Result<(), String> {
    trusted_shell(&view)?;
    let (id, _) = module(&module_id).ok_or("未登记的工作窗口")?;
    let windows = app.state::<DesktopWindows>();
    let _opening = windows.open.lock().await;
    let win = app
        .get_webview_window(&format!("work-{id}"))
        .ok_or("窗口已关闭")?;
    match action {
        WindowAction::Focus => focus(&win)?,
        WindowAction::Minimize => win.minimize().map_err(err)?,
        WindowAction::Close => win.close().map_err(err)?,
    }
    signal(&app);
    Ok(())
}

fn voice_request_allowed(module: &str, kind: &str) -> bool {
    match module {
        "chat" => matches!(
            kind,
            "sync" | "context" | "start" | "stop" | "cancel" | "call" | "speak"
        ),
        "settings" => kind == "speak",
        _ => false,
    }
}

#[tauri::command]
pub(crate) async fn desktop_voice_request(
    view: Webview,
    app: AppHandle,
    request: Value,
) -> Result<(), String> {
    let (id, _) = window_module(view.label()).ok_or("语音请求需要工作窗口")?;
    trusted_module(&view, id)?;
    let kind = request["kind"].as_str().unwrap_or_default();
    if !voice_request_allowed(id, kind) {
        return Err("当前工作窗口无权执行此语音操作".into());
    }
    app.emit_to(
        "main",
        "desktop-voice:request",
        json!({ "source": view.label(), "request": request }),
    )
    .map_err(err)
}

pub(crate) fn window_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label();
    if window_module(label).is_none() {
        return;
    }
    #[cfg(windows)]
    if matches!(event, WindowEvent::CloseRequested { .. }) {
        save_placement(window);
    }
    if matches!(event, WindowEvent::Destroyed) {
        let app = window.app_handle();
        app.state::<DesktopWindows>()
            .pending
            .lock()
            .unwrap()
            .remove(label);
        if label == "work-chat" {
            let _ = app.emit_to(
                "main",
                "desktop-voice:request",
                json!({ "source": label, "request": { "kind": "closed" } }),
            );
        }
    }
    if matches!(
        event,
        WindowEvent::Destroyed | WindowEvent::Focused(_) | WindowEvent::Resized(_)
    ) {
        // Resolving handles synchronously in a lifecycle callback can block WebView2 creation.
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            signal(&app);
        });
    }
}

#[cfg(windows)]
pub(crate) fn save_placement(window: &tauri::Window) {
    if let Some((id, _)) = window_module(window.label()) {
        if let Err(error) = placement::save(window, id) {
            tracing::warn!(%error, module=id, "Could not save work window position");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn screen_awake_is_an_idle_request_and_clears_on_disable() {
        use windows::Win32::System::Power::{
            ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
        };
        assert_eq!(
            display_request(true),
            ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
        );
        assert_eq!(display_request(false), ES_CONTINUOUS);
    }
    #[test]
    fn destinations_keep_native_hosts_in_main() {
        assert_eq!(
            destination("/chat/abc?view=history").unwrap().unwrap().0,
            "chat"
        );
        assert!(destination("/browser?url=https://example.com/")
            .unwrap()
            .is_none());
        assert!(destination("/desktop/apps/example").unwrap().is_none());
        for invalid in [
            "//outside.local",
            "/chat/../floating/pet",
            "/chat/%2e%2e/secret",
            "/browser/window",
            "/floating/monitor",
        ] {
            assert!(destination(invalid).is_err(), "{invalid}");
        }
        assert!(window_module("browser-content-1").is_none());
    }
}
