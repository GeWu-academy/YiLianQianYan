//! Desktop-only, user-invoked task switching.
pub(crate) mod panel;
#[derive(serde::Serialize)]
pub(crate) struct Task {
    id: String,
    title: String,
    app: String,
    minimized: bool,
    icon: Option<String>,
}

#[tauri::command]
pub(crate) async fn desktop_stage(
    view: tauri::Webview,
    target: Option<String>,
    minimize: Option<bool>,
) -> Result<Vec<Task>, String> {
    if view.label() != panel::LABEL && view.label() != super::LABEL {
        return Err("请从美化桌面打开台前调度".into());
    }
    crate::browser::trusted_app_origin(&view)?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        native::run(target, minimize.unwrap_or(false))
    })
    .await
    .map_err(super::strerr)?;
    #[cfg(not(windows))]
    Err("仅 Windows 桌面支持窗口切换".into())
}

#[cfg(windows)]
mod native {
    use super::Task;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use windows::{
        core::{BOOL, PWSTR},
        Win32::{Foundation::*, System::Threading::*, UI::WindowsAndMessaging::*},
    };

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(window: HWND, attr: u32, value: *mut u32, bytes: u32) -> i32;
    }

    fn process(pid: u32) -> Option<(String, u64)> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut path = [0u16; 1024];
            let mut size = path.len() as u32;
            let mut start = FILETIME::default();
            let times = GetProcessTimes(
                handle,
                &mut start,
                &mut FILETIME::default(),
                &mut FILETIME::default(),
                &mut FILETIME::default(),
            );
            let name = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut size,
            );
            let _ = CloseHandle(handle);
            times.ok()?;
            name.ok()?;
            let full = String::from_utf16_lossy(&path[..size as usize]);
            let app = std::path::Path::new(&full)
                .file_stem()?
                .to_string_lossy()
                .to_string();
            Some((
                app,
                (u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime),
            ))
        }
    }

    pub(super) fn task(h: HWND, art: bool) -> Option<Task> {
        unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(h, Some(&mut pid));
            if pid == 0
                || pid == std::process::id()
                || !IsWindowVisible(h).as_bool()
                || h == GetShellWindow()
            {
                return None;
            }
            let style = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            if style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0
                || (style & WS_EX_APPWINDOW.0 == 0 && GetWindow(h, GW_OWNER).is_ok())
            {
                return None;
            }
            let mut cloaked = 0;
            // DWMWA_CLOAKED excludes shells suspended on a different virtual desktop.
            if DwmGetWindowAttribute(h, 14, &mut cloaked, 4) >= 0 && cloaked != 0 {
                return None;
            }
            let mut text = [0u16; 384];
            let n = GetWindowTextW(h, &mut text);
            if n <= 0 {
                return None;
            }
            let title = String::from_utf16_lossy(&text[..n as usize])
                .trim()
                .to_owned();
            let mut class = [0u16; 128];
            let length = GetClassNameW(h, &mut class);
            if title.is_empty()
                || matches!(
                    String::from_utf16_lossy(&class[..length as usize]).as_str(),
                    "Progman"
                        | "WorkerW"
                        | "Shell_TrayWnd"
                        | "Shell_SecondaryTrayWnd"
                        | "Windows.UI.Core.CoreWindow"
                )
            {
                return None;
            }
            let (app, start) = process(pid)?;
            let icon = if art {
                let raw = GetClassLongPtrW(h, GCLP_HICON);
                let raw = if raw == 0 {
                    GetClassLongPtrW(h, GCLP_HICONSM)
                } else {
                    raw
                };
                if raw == 0 {
                    None
                } else {
                    CopyIcon(HICON(raw as _))
                        .ok()
                        .and_then(|owned| super::super::shortcuts::encode_icon(owned).ok())
                        .map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
                }
            } else {
                None
            };
            Some(Task {
                id: format!("{pid}-{start}-{}", h.0 as usize),
                title,
                app,
                minimized: IsIconic(h).as_bool(),
                icon,
            })
        }
    }

    // A video or slideshow can stay fullscreen while the user works on a second
    // monitor. When focus is elsewhere, use the first visible app on the panel's
    // screen. This check needs neither process access nor titles or thumbnails.
    pub(super) fn fullscreen(panel: HWND) -> bool {
        use windows::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONULL};
        struct Probe {
            panel: HWND,
            covered: bool,
        }
        unsafe extern "system" fn visit(h: HWND, data: LPARAM) -> BOOL {
            let probe = &mut *(data.0 as *mut Probe);
            if h == probe.panel
                || !IsWindowVisible(h).as_bool()
                || IsIconic(h).as_bool()
                || GetWindowLongPtrW(h, GWL_EXSTYLE) as u32
                    & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0)
                    != 0
                || MonitorFromWindow(h, MONITOR_DEFAULTTONULL)
                    != MonitorFromWindow(probe.panel, MONITOR_DEFAULTTONULL)
            {
                return true.into();
            }
            let mut cloaked = 0;
            if DwmGetWindowAttribute(h, 14, &mut cloaked, 4) >= 0 && cloaked != 0 {
                return true.into();
            }
            probe.covered = crate::floating::window_fills_monitor(probe.panel, h);
            false.into()
        }
        unsafe {
            let front = GetForegroundWindow();
            if !front.is_invalid()
                && front != panel
                && MonitorFromWindow(front, MONITOR_DEFAULTTONULL)
                    == MonitorFromWindow(panel, MONITOR_DEFAULTTONULL)
            {
                return crate::floating::window_fills_monitor(panel, front);
            }
            let mut probe = Probe {
                panel,
                covered: false,
            };
            let _ = EnumWindows(Some(visit), LPARAM(&mut probe as *mut _ as isize));
            probe.covered
        }
    }

    pub(super) fn run(target: Option<String>, minimize: bool) -> Result<Vec<Task>, String> {
        unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
            (*(data.0 as *mut Vec<HWND>)).push(window);
            true.into()
        }
        let mut handles = Vec::<HWND>::new();
        unsafe { EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize)) }
            .map_err(|e| e.to_string())?;
        let Some(id) = target else {
            return Ok(handles.into_iter().filter_map(|h| task(h, true)).collect());
        };
        let h = handles
            .into_iter()
            .find(|h| task(*h, false).is_some_and(|row| row.id == id))
            .ok_or("窗口已关闭或已移至另一桌面")?;
        unsafe {
            if minimize || IsIconic(h).as_bool() {
                let _ = ShowWindowAsync(h, if minimize { SW_MINIMIZE } else { SW_RESTORE });
            }
            for _ in 0..30 {
                if !IsWindow(Some(h)).as_bool() {
                    return Err("窗口已关闭".into());
                }
                if minimize {
                    if IsIconic(h).as_bool() {
                        return Ok(vec![]);
                    }
                } else if !IsIconic(h).as_bool() {
                    let _ = SetForegroundWindow(h);
                    if GetForegroundWindow() == h {
                        return Ok(vec![]);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(18));
            }
        }
        Err("系统未确认窗口切换，请在任务栏选择该窗口".into())
    }
}
