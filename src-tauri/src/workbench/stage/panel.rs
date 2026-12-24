use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
pub(crate) const LABEL: &str = "desktop-stage";
#[derive(serde::Deserialize)]
pub(crate) struct Slot {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

pub(crate) fn cleanup(window: &tauri::Window) {
    if window.label() == super::super::LABEL {
        if let Some(panel) = window.app_handle().get_webview_window(LABEL) {
            let _ = panel.destroy();
        }
    }
    #[cfg(windows)]
    if window.label() == LABEL {
        thumbs::clear();
    }
}

fn position(panel: &WebviewWindow, expanded: bool, count: usize) -> Result<(), String> {
    let err = super::super::strerr;
    let screen = panel
        .app_handle()
        .get_webview_window(super::super::LABEL)
        .ok_or("桌面未打开")?
        .current_monitor()
        .map_err(err)?
        .ok_or("无法识别当前屏幕")?;
    let scale = screen.scale_factor();
    let area = screen.work_area();
    let width = if expanded { 178.0 } else { 10.0 };
    let height = if expanded {
        (count.clamp(1, 5) * 121 + 100) as f64
    } else {
        116.0
    };
    let h = ((height * scale) as u32).min(area.size.height.saturating_sub(16));
    panel
        .set_size(tauri::PhysicalSize::new((width * scale) as u32, h))
        .map_err(err)?;
    panel
        .set_position(tauri::PhysicalPosition::new(
            area.position.x,
            area.position.y + ((area.size.height - h) / 2) as i32,
        ))
        .map_err(err)?;
    Ok(())
}

// Keep both the pinned rail and its collapsed hover target out of fullscreen apps.
// F11 changes geometry without a foreground event. Check before the first show and
// keep watching while the WebView is hidden (its own timers may be suspended).
#[cfg(windows)]
fn watch_fullscreen(panel: WebviewWindow) {
    let stop = tokio_util::sync::CancellationToken::new();
    let closed = stop.clone();
    panel.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            closed.cancel();
        }
    });
    tauri::async_runtime::spawn(async move {
        use windows::Win32::UI::WindowsAndMessaging::{
            IsWindowVisible, ShowWindowAsync, SW_HIDE, SW_SHOWNOACTIVATE,
        };
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                biased;
                _ = stop.cancelled() => break,
                _ = tick.tick() => {
                    let Ok(hwnd) = panel.hwnd() else { break };
                    unsafe {
                        let hide = super::native::fullscreen(hwnd);
                        if hide == IsWindowVisible(hwnd).as_bool() {
                            let _ = ShowWindowAsync(hwnd, if hide { SW_HIDE } else { SW_SHOWNOACTIVATE });
                        }
                    }
                }
            }
        }
    });
}

#[tauri::command]
pub(crate) async fn stage_surface(
    view: tauri::Webview,
    app: tauri::AppHandle,
    action: String,
    count: Option<usize>,
    slots: Option<Vec<Slot>>,
) -> Result<Vec<String>, String> {
    crate::browser::trusted_app_origin(&view)?;
    let err = super::super::strerr;
    if view.label() == super::super::LABEL && matches!(action.as_str(), "open" | "resume") {
        if let Some(panel) = app.get_webview_window(LABEL) {
            if action == "open" {
                panel
                    .eval("window.dispatchEvent(new Event('stage-open'))")
                    .map_err(err)?;
            }
            return Ok(vec![]);
        }
        let url = if action == "open" {
            "floating/desktop-stage?open=1"
        } else {
            "floating/desktop-stage"
        };
        let builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App(url.into()))
            .title("台前调度")
            .inner_size(178.0, 350.0)
            .focused(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .disable_drag_drop_handler()
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .visible(false);
        #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
        let builder = builder.data_directory(
            crate::browser::fixture_root()
                .ok_or("缺少测试资料目录")?
                .join("main-webview"),
        );
        let panel = builder.build().map_err(err)?;
        position(&panel, action == "open", 2)?;
        #[cfg(windows)]
        watch_fullscreen(panel);
        #[cfg(not(windows))]
        panel.show().map_err(err)?;
        return Ok(vec![]);
    }
    if view.label() != LABEL {
        return Err("仅从台前调度窗口操作".into());
    }
    let panel = app.get_webview_window(LABEL).ok_or("面板已关闭")?;
    #[cfg(windows)]
    if action == "previews" {
        return thumbs::update(&panel, slots.unwrap_or_default());
    }
    #[cfg(windows)]
    thumbs::clear();
    match action.as_str() {
        "close" => panel.destroy().map_err(err)?,
        "expand" | "fold" => position(&panel, action == "expand", count.unwrap_or(1))?,
        _ => return Err("未知面板操作".into()),
    }
    Ok(vec![])
}

#[cfg(windows)]
mod thumbs {
    use super::*;
    use std::sync::Mutex;
    use windows::Win32::Foundation::{HWND, RECT, SIZE};
    // Layout matches the packed DWM_THUMBNAIL_PROPERTIES in the Windows SDK.
    #[repr(C, packed)]
    struct Props {
        flags: u32,
        dest: RECT,
        source: RECT,
        opacity: u8,
        visible: i32,
        client_only: i32,
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmRegisterThumbnail(dst: HWND, src: HWND, id: *mut isize) -> i32;
        fn DwmUpdateThumbnailProperties(id: isize, properties: *const Props) -> i32;
        fn DwmQueryThumbnailSourceSize(id: isize, size: *mut SIZE) -> i32;
        fn DwmUnregisterThumbnail(id: isize) -> i32;
    }
    static ACTIVE: Mutex<Vec<isize>> = Mutex::new(Vec::new());
    fn release(handles: &mut Vec<isize>) {
        for handle in handles.drain(..) {
            unsafe {
                DwmUnregisterThumbnail(handle);
            }
        }
    }
    pub(super) fn clear() {
        release(&mut ACTIVE.lock().unwrap());
    }
    pub(super) fn update(panel: &WebviewWindow, slots: Vec<Slot>) -> Result<Vec<String>, String> {
        let dst = panel.hwnd().map_err(super::super::super::strerr)?;
        let scale = panel.scale_factor().map_err(super::super::super::strerr)?;
        let mut active = ACTIVE.lock().unwrap();
        let mut next = Vec::new();
        let mut ids = Vec::new();
        for slot in slots.into_iter().take(6) {
            let Some(raw) = slot
                .id
                .rsplit('-')
                .next()
                .and_then(|s| s.parse::<usize>().ok())
            else {
                continue;
            };
            let src = HWND(raw as _);
            if !super::super::native::task(src, false).is_some_and(|task| task.id == slot.id) {
                continue;
            }
            let mut handle = 0;
            unsafe {
                if DwmRegisterThumbnail(dst, src, &mut handle) < 0 {
                    continue;
                }
                let mut size = SIZE::default();
                if DwmQueryThumbnailSourceSize(handle, &mut size) < 0
                    || size.cx <= 0
                    || size.cy <= 0
                {
                    DwmUnregisterThumbnail(handle);
                    continue;
                }
                let ratio = (slot.w / size.cx as f64).min(slot.h / size.cy as f64);
                let (w, h) = (size.cx as f64 * ratio, size.cy as f64 * ratio);
                let (x, y) = (slot.x + (slot.w - w) / 2., slot.y + (slot.h - h) / 2.);
                let px = |n: f64| (n * scale).round() as i32;
                let props = Props {
                    flags: 1 | 4 | 8,
                    dest: RECT {
                        left: px(x),
                        top: px(y),
                        right: px(x + w),
                        bottom: px(y + h),
                    },
                    source: RECT::default(),
                    opacity: 255,
                    visible: 1,
                    client_only: 0,
                };
                if DwmUpdateThumbnailProperties(handle, &props) < 0 {
                    DwmUnregisterThumbnail(handle);
                    continue;
                }
            }
            next.push(handle);
            ids.push(slot.id);
        }
        release(&mut active);
        *active = next;
        Ok(ids)
    }
}
