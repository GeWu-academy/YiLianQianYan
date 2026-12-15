//! One STA owns each Explorer menu from enumeration until the user selects or dismisses it.
pub(crate) mod icon;
mod menu;

use super::{strerr, trusted, LABEL};
use menu::BackgroundMenu;
use serde::Serialize;
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::{mpsc, Arc, Mutex},
};
use tauri::Webview;
use tokio::sync::oneshot;
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{HANDLE, HWND, LPARAM, POINT, RECT, RPC_S_CALLPENDING, WPARAM},
        Graphics::Gdi::ClientToScreen,
        System::{
            Com::{
                CoWaitForMultipleHandles, COWAIT_DISPATCH_CALLS, COWAIT_DISPATCH_WINDOW_MESSAGES,
            },
            Ole::{OleInitialize, OleUninitialize},
            Threading::{CreateEventW, SetEvent},
        },
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

#[derive(Serialize)]
pub(crate) struct Opened {
    session: String,
    items: Vec<menu::Entry>,
}

struct Select {
    index: u32,
    point: POINT,
    parents: Option<RECT>,
    left: bool,
    result: oneshot::Sender<Result<bool, String>>,
}

struct Lease {
    session: String,
    board: usize,
    tx: mpsc::Sender<Select>,
    event: Arc<OwnedHandle>,
}
impl Drop for Lease {
    fn drop(&mut self) {
        // A signalled event with no selection means cancel.
        unsafe {
            let _ = SetEvent(HANDLE(self.event.as_raw_handle()));
        }
    }
}
static LIVE: Mutex<Option<Lease>> = Mutex::new(None);

fn board(view: &Webview) -> Result<HWND, String> {
    if view.label() != LABEL {
        return Err("请从桌面右键菜单操作".into());
    }
    trusted(view)?;
    view.window().hwnd().map_err(strerr)
}
unsafe fn host_view(board: HWND) -> Result<HWND, String> {
    let parent = GetAncestor(board, GA_PARENT);
    if parent.is_invalid() {
        return Err("当前窗口没有桌面宿主".into());
    }
    FindWindowExW(Some(parent), None, w!("SHELLDLL_DefView"), PCWSTR::null())
        .map_err(|_| "当前桌面没有可用的 Windows 图标视图".into())
}
fn screen_point(board: HWND, x: f64, y: f64) -> Result<POINT, String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("桌面坐标无效".into());
    }
    unsafe {
        let scale = f64::from(GetDpiForWindow(board)) / 96.0;
        let mut p = POINT {
            x: (x * scale).round() as i32,
            y: (y * scale).round() as i32,
        };
        ClientToScreen(board, &mut p).ok().map_err(strerr)?;
        Ok(p)
    }
}
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            OleUninitialize();
        }
    }
}

#[tauri::command]
pub(crate) async fn desktop_shell_menu_open(
    view: Webview,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<Opened, String> {
    let hwnd = board(&view)?;
    let point = match x.zip(y) {
        Some((x, y)) => screen_point(hwnd, x, y)?,
        None => {
            let mut p = POINT::default();
            unsafe { GetCursorPos(&mut p) }.map_err(strerr)?;
            p
        }
    };
    let event = unsafe {
        Arc::new(OwnedHandle::from_raw_handle(
            CreateEventW(None, false, false, None).map_err(strerr)?.0,
        ))
    };
    let (tx, rx) = mpsc::channel();
    let (send, recv) = oneshot::channel();
    let session = uuid::Uuid::new_v4().to_string();
    let board = hwnd.0 as usize;
    *LIVE.lock().map_err(strerr)? = Some(Lease {
        session: session.clone(),
        board,
        tx,
        event: event.clone(),
    });
    let thread_session = session.clone();
    let spawn = std::thread::Builder::new()
        .name("desktop-shell-menu".into())
        .spawn(move || unsafe {
            let hwnd = HWND(board as _);
            let init = || {
                OleInitialize(None).map_err(strerr)?;
                let sta = Apartment;
                let expected = host_view(hwnd)?;
                // A private test desktop or an Explorer restart must never resolve to another desktop.
                let shell = GetShellWindow();
                let mut owner = 0;
                let mut explorer = 0;
                GetWindowThreadProcessId(expected, Some(&mut owner));
                if shell.is_invalid() {
                    return Err("当前桌面没有活动的 Explorer".into());
                }
                GetWindowThreadProcessId(shell, Some(&mut explorer));
                if owner == 0 || owner != explorer {
                    return Err("当前桌面的 Explorer 正在切换".into());
                }
                let view = super::desktop_view::active().map_err(strerr)?;
                if view.GetWindow().map_err(strerr)? != expected {
                    return Err("当前桌面的 Explorer 正在切换".into());
                }
                let menu = BackgroundMenu::desktop(&view, point)?;
                let items = menu.items()?;
                Ok((sta, menu, items))
            };
            let (_sta, menu, items) = match init() {
                Ok(loaded) => loaded,
                Err(error) => {
                    let _ = send.send(Err(error));
                    return;
                }
            };
            if send
                .send(Ok(Opened {
                    session: thread_session,
                    items,
                }))
                .is_err()
            {
                return;
            }
            let handle = HANDLE(event.as_raw_handle());
            let flags = (COWAIT_DISPATCH_CALLS.0 | COWAIT_DISPATCH_WINDOW_MESSAGES.0) as u32;
            loop {
                match CoWaitForMultipleHandles(flags, 2000, &[handle]) {
                    Ok(_) => {}
                    Err(error)
                        if error.code() == RPC_S_CALLPENDING && IsWindow(Some(hwnd)).as_bool() =>
                    {
                        continue
                    }
                    Err(_) => return,
                }
                let Ok(selected) = rx.try_recv() else { return };
                let result = if IsWindow(Some(hwnd)).as_bool() {
                    menu.select(
                        selected.index,
                        selected.point,
                        selected.parents,
                        selected.left,
                    )
                } else {
                    Err("桌面窗口已关闭".into())
                };
                // Escape only dismissed the native level. Its parent still owns these indices.
                let cancelled = matches!(result, Ok(false));
                if selected.result.send(result).is_err() || !cancelled {
                    return;
                }
            }
        });
    let result = match spawn {
        Ok(_) => recv
            .await
            .map_err(|_| "Windows 桌面菜单已关闭".to_string())
            .and_then(|value| value),
        Err(error) => Err(strerr(error)),
    };
    if result.is_err() {
        release(board, &session)?;
    }
    result
}

fn release(board: usize, session: &str) -> Result<(), String> {
    let mut active = LIVE.lock().map_err(strerr)?;
    if active
        .as_ref()
        .is_some_and(|l| l.board == board && l.session == session)
    {
        active.take();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_shell_menu_close(view: Webview, session: String) -> Result<(), String> {
    release(board(&view)?.0 as usize, &session)
}

#[tauri::command]
pub(crate) async fn desktop_shell_menu_select(
    view: Webview,
    session: String,
    index: u32,
    x: f64,
    y: f64,
    parents: Option<[f64; 4]>,
    left: Option<bool>,
) -> Result<bool, String> {
    let board_id = board(&view)?.0 as usize;
    let point = screen_point(HWND(board_id as _), x, y)?;
    let parents = if let Some([x1, y1, x2, y2]) = parents {
        let top = screen_point(HWND(board_id as _), x1, y1)?;
        let bottom = screen_point(HWND(board_id as _), x2, y2)?;
        Some(RECT {
            left: top.x,
            top: top.y,
            right: bottom.x,
            bottom: bottom.y,
        })
    } else {
        None
    };
    let (result, recv) = oneshot::channel();
    {
        let active = LIVE.lock().map_err(strerr)?;
        let lease = active
            .as_ref()
            .filter(|l| l.board == board_id && l.session == session)
            .ok_or("菜单已关闭，请重新右键打开")?;
        lease
            .tx
            .send(Select {
                index,
                point,
                parents,
                left: left.unwrap_or(false),
                result,
            })
            .map_err(|_| "菜单已关闭".to_string())?;
        unsafe {
            SetEvent(HANDLE(lease.event.as_raw_handle())).map_err(strerr)?;
        }
    }
    let outcome = recv
        .await
        .unwrap_or_else(|_| Err("Windows 菜单已关闭".to_string()));
    if !matches!(outcome, Ok(false)) {
        release(board_id, &session)?;
    }
    outcome
}

unsafe fn system_popup(hwnd: HWND, point: POINT) -> Result<(), String> {
    let target = host_view(hwnd)?;
    let source =
        FindWindowExW(Some(target), None, w!("SysListView32"), PCWSTR::null()).unwrap_or(target);
    // Explorer routes WM_CONTEXTMENU by its current selection, even when the
    // requested position is empty. Match the selection change of a real blank click.
    const LVM_GETSELECTEDCOUNT: u32 = 0x1000 + 50;
    let mut selected = 0;
    if source != target
        && SendMessageTimeoutW(
            source,
            LVM_GETSELECTEDCOUNT,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            500,
            Some(&mut selected),
        )
        .0 == 0
    {
        return Err("Windows 图标视图暂未响应".into());
    }
    if selected != 0 {
        OleInitialize(None).map_err(strerr)?;
        let _sta = Apartment;
        let view = super::desktop_view::active().map_err(strerr)?;
        if view.GetWindow().map_err(strerr)? != target {
            return Err("当前桌面的 Explorer 正在切换".into());
        }
        view.SelectItem(
            std::ptr::null(),
            windows::Win32::UI::Shell::SVSI_DESELECTOTHERS.0 as u32,
        )
        .map_err(strerr)?;
    }
    let pos = LPARAM(((point.y as u16 as u32) << 16 | point.x as u16 as u32) as isize);
    PostMessageW(Some(target), WM_CONTEXTMENU, WPARAM(source.0 as usize), pos).map_err(strerr)
}

#[tauri::command]
pub(crate) async fn desktop_shell_menu_native(view: Webview, x: f64, y: f64) -> Result<(), String> {
    let board_id = board(&view)?.0 as usize;
    let point = screen_point(HWND(board_id as _), x, y)?;
    let (tx, rx) = oneshot::channel();
    std::thread::Builder::new()
        .name("desktop-system-popup".into())
        .spawn(move || {
            let _ = tx.send(unsafe { system_popup(HWND(board_id as _), point) });
        })
        .map_err(strerr)?;
    rx.await.map_err(|_| "Windows 桌面菜单已关闭".to_string())?
}
