//! Non-activating companion for the Windows notification centre calendar.
//! Does not hook Explorer, replace the clock or write to an external calendar.
#[cfg(test)]
mod live;
mod probe;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST},
    UI::{
        HiDpi::GetDpiForWindow,
        WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW},
    },
};

const LABEL: &str = "taskbar-calendar";
#[derive(Clone, Debug, PartialEq, Serialize)]
struct Selection {
    month: String,
    date: Option<String>,
}
#[derive(Clone, Debug, PartialEq)]
struct Anchor {
    handle: isize,
    left: i32,
    right: i32,
    top: i32,
    bottom: i32,
    selection: Selection,
}
#[derive(Default)]
pub(crate) struct Controller {
    enabled: AtomicBool,
    dismissed: AtomicBool,
    active: Mutex<Option<Selection>>,
}

fn preference_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("taskbar-calendar.disabled"))
}
#[tauri::command]
pub(crate) async fn taskbar_calendar_preference(
    view: tauri::Webview,
    app: AppHandle,
    enabled: Option<bool>,
) -> Result<bool, String> {
    crate::desktop_perception::trusted_main(&view)?;
    let state = app.state::<Controller>();
    if let Some(enabled) = enabled {
        let file = preference_file(&app)?;
        if !enabled {
            std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
            std::fs::write(&file, b"").map_err(|e| e.to_string())?;
        } else if file.exists() {
            std::fs::remove_file(file).map_err(|e| e.to_string())?;
        }
        state.enabled.store(enabled, Ordering::Release);
        let _ = app.emit_to("main", "taskbar-calendar:preference", enabled);
    }
    Ok(state.enabled.load(Ordering::Acquire))
}

fn trusted(view: &tauri::Webview) -> Result<(), String> {
    if view.label() != LABEL {
        return Err("仅供系统日历旁的待办窗口使用".into());
    }
    crate::browser::trusted_app_origin(view)
}

#[tauri::command]
pub(crate) async fn taskbar_calendar_read(
    view: tauri::Webview,
    app: AppHandle,
) -> Result<Value, String> {
    trusted(&view)?;
    let state = app.state::<Controller>();
    let selection = state.active.lock().unwrap().clone();
    if selection.is_none() {
        return Ok(Value::Null);
    }
    let day = crate::workbench::bridge::calendar_agenda(&app).await?;
    if *state.active.lock().unwrap() != selection {
        return Ok(Value::Null);
    }
    Ok(json!({"selection":selection,"scope":day["scope"],"agenda":day["agenda"]}))
}

#[tauri::command]
pub(crate) async fn taskbar_calendar_action(
    view: tauri::Webview,
    app: AppHandle,
    action: String,
    scope: Option<String>,
    id: Option<String>,
    date: Option<String>,
) -> Result<(), String> {
    trusted(&view)?;
    let state = app.state::<Controller>();
    if action == "dismiss" {
        state.dismissed.store(true, Ordering::Release);
        return Ok(());
    }
    let selection = state
        .active
        .lock()
        .unwrap()
        .clone()
        .ok_or("系统日历已收起")?;
    let day = crate::workbench::bridge::calendar_agenda(&app).await?;
    if day["scope"].as_str() != scope.as_deref()
        || *state.active.lock().unwrap() != Some(selection.clone())
    {
        return Err("请重新选择日期".into());
    }
    let route = match action.as_str() {
        "open" if id.is_none() => "/today?view=agenda".to_owned(),
        "open" => {
            let id = id.unwrap();
            if !["today", "upcoming", "deferred"].iter().any(|k| {
                day["agenda"][k]
                    .as_array()
                    .is_some_and(|list| list.iter().any(|row| row["id"] == id))
            }) {
                return Err("该待办已经更新".into());
            }
            let mut target = tauri::Url::parse("http://localhost/today").unwrap();
            target.query_pairs_mut().append_pair("item", &id);
            format!("/today?{}", target.query().unwrap())
        }
        "add" => {
            let selected = selection.date.as_deref().or_else(|| {
                day["agenda"]["date"]
                    .as_str()
                    .filter(|s| s.starts_with(&selection.month))
            });
            let date = selected
                .filter(|s| Some(*s) == date.as_deref())
                .ok_or("请先在系统日历中选择日期")?;
            format!("/today?view=agenda&addDeadline={date}")
        }
        _ => return Err("未知的日历操作".into()),
    };
    crate::desktop_windows::show_calendar_task(&app, route)
}

fn position(a: &Anchor, work: [i32; 4], scale: f64) -> Option<[i32; 4]> {
    let [left, top, right, bottom] = work;
    let gap = (8. * scale).round() as i32;
    let before = a.left - left - gap * 2;
    let after = right - a.right - gap * 2;
    let width = ((324. * scale) as i32).min(before.max(after));
    let height = (a.bottom - a.top)
        .min((430. * scale) as i32)
        .min(bottom - top - 2 * gap);
    if width < (224. * scale) as i32 || height < (130. * scale) as i32 {
        return None;
    }
    let x = if before >= width {
        a.left - gap - width
    } else {
        a.right + gap
    };
    let y = (a.bottom - height).clamp(top + gap, bottom - gap - height);
    Some([x, y, width, height])
}

fn attach(app: &AppHandle, anchor: &Anchor) -> Result<WebviewWindow, String> {
    let hwnd = HWND(anchor.handle as _);
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let dpi = unsafe {
        if !GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info).as_bool()
        {
            return Err("无法识别日历屏幕".into());
        }
        GetDpiForWindow(hwnd)
    };
    if dpi == 0 {
        return Err("日历已收起".into());
    }
    let r = info.rcWork;
    let [x, y, w, h] = position(anchor, [r.left, r.top, r.right, r.bottom], dpi as f64 / 96.)
        .ok_or("日历旁空间不足")?;
    let win = if let Some(win) = app.get_webview_window(LABEL) {
        win
    } else {
        let builder = WebviewWindowBuilder::new(
            app,
            LABEL,
            WebviewUrl::App("floating/taskbar-calendar".into()),
        )
        .title("忆涟 · 日历待办")
        .inner_size(324., 340.)
        .visible(false)
        .focused(false)
        .focusable(false)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .resizable(false)
        .disable_drag_drop_handler();
        #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
        let builder = builder.data_directory(
            crate::browser::fixture_root()
                .ok_or("缺少测试资料目录")?
                .join("main-webview"),
        );
        builder.build().map_err(|e| e.to_string())?
    };
    if probe::shell() != Some(anchor.handle) {
        return Err("系统日历已收起".into());
    }
    let target = win.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        SetWindowPos(
            target,
            Some(HWND_TOPMOST),
            x,
            y,
            w,
            h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(win)
}

pub(crate) fn start(app: AppHandle) {
    let enabled = preference_file(&app).is_ok_and(|file| !file.exists());
    app.state::<Controller>()
        .enabled
        .store(enabled, Ordering::Release);
    tauri::async_runtime::spawn(async move {
        let mut current: Option<Anchor> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(if current.is_some() {
                140
            } else {
                340
            }))
            .await;
            let state = app.state::<Controller>();
            let shell = if state.enabled.load(Ordering::Acquire) {
                probe::shell()
            } else {
                None
            };
            if shell.is_none() {
                state.dismissed.store(false, Ordering::Release);
            }
            let next = if let Some(raw) = shell.filter(|_| !state.dismissed.load(Ordering::Acquire))
            {
                tauri::async_runtime::spawn_blocking(move || probe::observe(raw))
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };
            if current == next {
                continue;
            }
            if let Some(ref anchor) = next {
                if let Ok(win) = attach(&app, anchor) {
                    *state.active.lock().unwrap() = Some(anchor.selection.clone());
                    let _ = win.emit_to(LABEL, "taskbar-calendar:changed", true);
                    current = next;
                    continue;
                }
            }
            *state.active.lock().unwrap() = None;
            if let Some(win) = app.get_webview_window(LABEL) {
                // Match the native non-activating show above. Tao's internal
                // visibility flag still reflects the initially hidden window.
                if let Ok(hwnd) = win.hwnd() {
                    use windows::Win32::UI::WindowsAndMessaging::{
                        SWP_HIDEWINDOW, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
                    };
                    unsafe {
                        let _ = SetWindowPos(
                            hwnd,
                            None,
                            0,
                            0,
                            0,
                            0,
                            SWP_HIDEWINDOW
                                | SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_NOZORDER
                                | SWP_NOACTIVATE,
                        );
                    }
                }
                let _ = win.emit_to(LABEL, "taskbar-calendar:changed", false);
            }
            current = None;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn taskbar_calendar_stays_inside_work_area_and_outside_shell() {
        let mut a = Anchor {
            handle: 0,
            left: 1470,
            right: 1920,
            top: 562,
            bottom: 1002,
            selection: Selection {
                month: "2026-12".into(),
                date: None,
            },
        };
        assert_eq!(
            position(&a, [0, 0, 1920, 1080], 1.25),
            Some([1055, 562, 405, 440])
        );
        a.left = -1920;
        a.right = -1470;
        assert_eq!(
            position(&a, [-1920, 0, 0, 1080], 1.25),
            Some([-1460, 562, 405, 440])
        );
        assert_eq!(position(&a, [-1920, 0, -1400, 1080], 1.25), None);
    }
}
