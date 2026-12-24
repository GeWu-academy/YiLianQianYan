//! User-invoked local app picker. Discovery never grants control or starts a process.
#[derive(serde::Serialize)]
pub(crate) struct Program {
    name: String,
    executable: String,
    title: String,
    identity: Option<yilian_backend::software::WindowIdentity>,
}
#[tauri::command]
pub(crate) async fn software_programs(
    view: tauri::Webview,
    source: String,
) -> Result<Vec<Program>, String> {
    if view.label() != "main" {
        return Err("请在主窗口选择软件".into());
    }
    crate::browser::trusted_app_origin(&view)?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || match source.as_str() {
        "running" => running(),
        "links" => Ok(crate::workbench::shortcuts::registration_links()?
            .into_iter()
            .map(|(name, executable)| Program {
                name,
                executable,
                title: String::new(),
                identity: None,
            })
            .collect()),
        _ => Err("未知软件来源".into()),
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Err("请在 Windows 端选择程序".into())
}

#[cfg(windows)]
fn running() -> Result<Vec<Program>, String> {
    use windows::{
        core::BOOL,
        Win32::{
            Foundation::{HWND, LPARAM},
            UI::WindowsAndMessaging::*,
        },
    };
    unsafe extern "system" fn collect(window: HWND, param: LPARAM) -> BOOL {
        if IsWindowVisible(window).as_bool()
            && window != GetShellWindow()
            && GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW.0 as isize == 0
            && GetWindow(window, GW_OWNER).is_err()
        {
            (*(param.0 as *mut Vec<HWND>)).push(window);
        }
        true.into()
    }
    let mut windows = Vec::<HWND>::new();
    unsafe { EnumWindows(Some(collect), LPARAM(&mut windows as *mut _ as isize)) }
        .map_err(|e| e.to_string())?;
    let mut rows = Vec::new();
    for h in windows {
        let mut title = [0u16; 260];
        let len = unsafe { GetWindowTextW(h, &mut title) };
        if len <= 0 {
            continue;
        }
        let Ok(identity) = crate::software::identity::read_identity(h) else {
            continue;
        };
        if matches!(
            identity.class_name.as_str(),
            "Progman"
                | "WorkerW"
                | "Windows.UI.Core.CoreWindow"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
        ) {
            continue;
        }
        let executable = identity.executable.clone();
        let Some(stem) = std::path::Path::new(&executable)
            .file_stem()
            .and_then(|s| s.to_str())
        else {
            continue;
        };
        let name = match stem.to_ascii_lowercase().as_str() {
            "weixin" | "wechat" => "微信",
            "explorer" => "文件资源管理器",
            "msedge" => "Microsoft Edge",
            "chrome" => "Google Chrome",
            _ => stem,
        }
        .to_string();
        rows.push(Program {
            name,
            executable,
            title: String::from_utf16_lossy(&title[..len as usize]),
            identity: Some(identity),
        });
    }
    Ok(rows)
}
