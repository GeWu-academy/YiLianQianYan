use super::{geometry::Rect, region_geometry::physical_rect, strerr, Region};
use tauri::{Emitter, WebviewWindow};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::{
            ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, EqualRgn, GetWindowRgn,
            GetWindowRgnBox, ScreenToClient, SetWindowRgn, HRGN, NULLREGION, RGN_OR,
        },
        UI::{
            HiDpi::{
                AreDpiAwarenessContextsEqual, GetThreadDpiAwarenessContext,
                GetWindowDpiAwarenessContext,
            },
            WindowsAndMessaging::{
                FindWindowExW, GetAncestor, GetClientRect, GetShellWindow, GetWindow,
                GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible,
                SetParent, SetWindowPos, GA_PARENT, GWL_STYLE, GW_HWNDPREV, HWND_TOP,
                SWP_FRAMECHANGED, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
                SWP_NOZORDER, SWP_SHOWWINDOW, WS_VISIBLE,
            },
        },
    },
};

unsafe fn process_id(hwnd: HWND) -> u32 {
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    pid
}

pub(super) fn owns_board(raw: isize) -> bool {
    unsafe { process_id(HWND(raw as _)) == std::process::id() }
}

unsafe fn desktop_view(owner: HWND, shell_pid: u32) -> Option<HWND> {
    if owner.is_invalid() || process_id(owner) != shell_pid {
        return None;
    }
    let view = FindWindowExW(Some(owner), None, w!("SHELLDLL_DefView"), PCWSTR::null()).ok()?;
    (process_id(view) == shell_pid).then_some(view)
}

unsafe fn desktop(current: Option<HWND>) -> Option<(HWND, HWND)> {
    // Explorer places DefView directly under Progman or one of its top-level WorkerW windows.
    let shell = GetShellWindow();
    #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
    let shell = if shell.is_invalid() && crate::browser::fixture_root().is_some() {
        FindWindowExW(None, None, w!("Progman"), PCWSTR::null()).ok()?
    } else {
        shell
    };
    let shell_pid = process_id(shell);
    if shell_pid == 0 {
        return None;
    }
    // Keep the current host during an Explorer transition. A child follows its
    // parent's visibility automatically, including the frame when it returns.
    let mut fallback =
        current.and_then(|owner| desktop_view(owner, shell_pid).map(|view| (owner, view)));
    if fallback.is_some_and(|(_, view)| IsWindowVisible(view).as_bool()) {
        return fallback;
    }
    if let Some(view) = desktop_view(shell, shell_pid) {
        if IsWindowVisible(view).as_bool() {
            return Some((shell, view));
        }
        if IsWindowVisible(shell).as_bool() {
            fallback.get_or_insert((shell, view));
        }
    }
    let mut previous = None;
    while let Ok(owner) = FindWindowExW(None, previous, w!("WorkerW"), PCWSTR::null()) {
        if let Some(view) = desktop_view(owner, shell_pid) {
            if IsWindowVisible(view).as_bool() {
                return Some((owner, view));
            }
            if IsWindowVisible(owner).as_bool() {
                fallback.get_or_insert((owner, view));
            }
        }
        previous = Some(owner);
    }
    // A desktop that hides its icons still has a valid icon host.
    fallback
}

async fn on_window<T: Send + 'static>(
    win: &WebviewWindow,
    run: impl FnOnce(HWND) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let board = win.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    win.run_on_main_thread(move || {
        let result = board.hwnd().map_err(strerr).and_then(run);
        let _ = send.send(result);
    })
    .map_err(strerr)?;
    receive.await.map_err(|_| "桌面工作台窗口已关闭")?
}

// Explorer owns the foreground. Showing a card must not activate its WebView
// or its parent, and native show/hide must use the same visibility mechanism.
pub(super) async fn set_visible(win: &WebviewWindow, visible: bool) -> Result<(), String> {
    on_window(win, move |hwnd| unsafe {
        if !visible {
            super::icon_layer::release(hwnd);
        }
        // IsWindowVisible also depends on Explorer's ancestors. Only change
        // the widget's own visibility bit when it differs from the request.
        if (GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_VISIBLE.0 != 0) == visible {
            return Ok(());
        }
        let visibility = if visible {
            SWP_SHOWWINDOW
        } else {
            SWP_HIDEWINDOW
        };
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            visibility | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
        .map_err(strerr)
    })
    .await
}

pub(super) async fn project(
    win: &WebviewWindow,
    area: Rect,
    initialize: bool,
) -> Result<Rect, String> {
    on_window(win, move |hwnd| unsafe {
        if process_id(hwnd) != std::process::id() {
            return Err("桌面宿主已退出".into());
        }
        if initialize {
            set_regions(hwnd, &[], [1.0, 1.0])?;
        }
        let current_parent = GetAncestor(hwnd, GA_PARENT);
        let (parent, icons) =
            desktop(Some(current_parent)).ok_or("找不到 Windows Explorer 的桌面窗口")?;
        let reparent = current_parent != parent;
        if initialize || reparent {
            super::icon_layer::recover_orphan(parent);
        }
        if reparent {
            // Reparenting across DPI awareness modes can change the entire app's DPI mode.
            if !AreDpiAwarenessContextsEqual(
                GetWindowDpiAwarenessContext(parent),
                GetWindowDpiAwarenessContext(hwnd),
            )
            .as_bool()
            {
                return Err("工作台和 Windows 桌面的 DPI 模式不一致".into());
            }
            let result = SetParent(hwnd, Some(parent));
            if GetAncestor(hwnd, GA_PARENT) != parent {
                return Err(result
                    .err()
                    .map(strerr)
                    .unwrap_or_else(|| "无法挂载到 Windows 桌面".into()));
            }
        }
        let mut current = RECT::default();
        GetWindowRect(hwnd, &mut current).map_err(strerr)?;
        let intended = RECT {
            left: area.x,
            top: area.y,
            right: area.x + area.width as i32,
            bottom: area.y + area.height as i32,
        };
        let mut previous = GetWindow(icons, GW_HWNDPREV);
        while let Ok(sibling) = previous {
            if sibling == hwnd {
                break;
            }
            previous = GetWindow(sibling, GW_HWNDPREV);
        }
        if reparent || current != intended {
            super::icon_layer::release(hwnd);
        }
        if reparent || current != intended || previous.is_err() {
            let mut point = POINT {
                x: area.x,
                y: area.y,
            };
            ScreenToClient(parent, &mut point).ok().map_err(strerr)?;
            SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                point.x,
                point.y,
                area.width as i32,
                area.height as i32,
                if reparent {
                    SWP_NOACTIVATE | SWP_FRAMECHANGED
                } else if current == intended {
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE
                } else {
                    SWP_NOACTIVATE
                },
            )
            .map_err(strerr)?;
        }
        super::page_wallpaper::refresh(hwnd).map_err(strerr)?;
        Ok(area)
    })
    .await
}

/// A window region owns only the visible card geometry. The rest of Explorer's icon view
/// remains unobstructed for normal desktop input and paint.
unsafe fn set_regions(hwnd: HWND, regions: &[Region], viewport: [f64; 2]) -> Result<(), String> {
    let mut client = RECT::default();
    let mut outer = RECT::default();
    let mut offset = POINT::default();
    GetClientRect(hwnd, &mut client).map_err(strerr)?;
    GetWindowRect(hwnd, &mut outer).map_err(strerr)?;
    ClientToScreen(hwnd, &mut offset).ok().map_err(strerr)?;
    let size = [client.right, client.bottom];
    let offset_x = offset.x - outer.left;
    let offset_y = offset.y - outer.top;
    let combined = OwnedRegion::create([0, 0, 0, 0])?;
    for region in regions {
        if let Some([left, top, right, bottom]) = physical_rect(
            [region.x, region.y, region.width, region.height],
            viewport,
            size,
        ) {
            let rect = OwnedRegion::create([
                left + offset_x,
                top + offset_y,
                right + offset_x,
                bottom + offset_y,
            ])?;
            if CombineRgn(Some(combined.0), Some(combined.0), Some(rect.0), RGN_OR).0 == 0 {
                return Err("无法合并桌面卡片区域".into());
            }
        }
    }
    let existing = OwnedRegion::create([0, 0, 0, 0])?;
    if GetWindowRgn(hwnd, existing.0).0 != 0 && EqualRgn(existing.0, combined.0).as_bool() {
        return Ok(());
    }
    if SetWindowRgn(hwnd, Some(combined.0), true) == 0 {
        return Err("无法应用桌面卡片区域".into());
    }
    // Windows takes ownership of a successfully installed region.
    std::mem::forget(combined);
    Ok(())
}

struct OwnedRegion(HRGN);
impl OwnedRegion {
    fn create([left, top, right, bottom]: [i32; 4]) -> Result<Self, String> {
        let handle = unsafe { CreateRectRgn(left, top, right, bottom) };
        if handle.is_invalid() {
            Err("无法创建桌面卡片区域".into())
        } else {
            Ok(Self(handle))
        }
    }
}
impl Drop for OwnedRegion {
    fn drop(&mut self) {
        let _ = unsafe { DeleteObject(self.0.into()) };
    }
}

pub(super) async fn regions(
    win: &WebviewWindow,
    regions: Vec<Region>,
    viewport: [f64; 2],
    private_page: Option<bool>,
    managed_icons: bool,
    input_ready: bool,
    blank_page: bool,
    menu_open: bool,
    wheel_pages: bool,
    wheel_icons: bool,
    native_icon_drag: bool,
    launch_grids: Vec<Region>,
) -> Result<(), String> {
    let board = win.clone();
    on_window(win, move |hwnd| unsafe {
        if let Some(separate) = private_page {
            super::page_wallpaper::configure(hwnd, separate, move |input| match input {
                super::page_wallpaper::PageInput::Focus => {
                    // A click on this page gives its embedded WebView the keyboard.
                    let _ = board.set_focus();
                    let _ = board.as_ref().set_focus();
                    // Transparent WebView2 pixels may pass the outside click to this sibling.
                    let _ = board.emit_to(
                        super::LABEL,
                        "desktop-workbench:gesture",
                        serde_json::json!({"kind":"dismiss"}),
                    );
                }
                super::page_wallpaper::PageInput::Menu(x, y) => {
                    super::gestures::open_menu(&board, POINT { x, y });
                }
                super::page_wallpaper::PageInput::Toggle if !menu_open => {
                    super::gestures::toggle(&board);
                }
                super::page_wallpaper::PageInput::Wheel(delta) if wheel_pages => {
                    super::gestures::send_wheel(&board, delta, false);
                }
                super::page_wallpaper::PageInput::IconWheel(delta) if wheel_icons => {
                    super::gestures::send_wheel(&board, delta, true);
                }
                _ => {}
            })
            .map_err(strerr)?;
        }
        if !managed_icons {
            super::icon_layer::release(hwnd);
        }
        set_regions(hwnd, &regions, viewport)?;
        let has_content = GetWindowRgnBox(hwnd, &mut RECT::default()).0 > NULLREGION.0;
        super::gestures::set_empty_ready(hwnd, input_ready && !has_content);
        if managed_icons {
            // Only a deliberately blank, interactive page may own an empty
            // region. Startup and failed renders must leave Explorer usable.
            super::icon_layer::configure(hwnd, has_content || (input_ready && blank_page))?;
        }
        let mut client = RECT::default();
        GetClientRect(hwnd, &mut client).map_err(strerr)?;
        let launch_grids = launch_grids
            .into_iter()
            .filter_map(|region| {
                physical_rect(
                    [region.x, region.y, region.width, region.height],
                    viewport,
                    [client.right, client.bottom],
                )
            })
            .collect();
        super::notifications::set_input_modes(
            hwnd,
            menu_open,
            wheel_pages,
            wheel_icons,
            native_icon_drag,
            private_page.unwrap_or(false),
            launch_grids,
        );
        Ok(())
    })
    .await
}

pub(super) async fn icon_wheel_parent(win: &WebviewWindow) -> Result<Option<isize>, String> {
    on_window(win, |hwnd| unsafe {
        Ok((super::notifications::system_icon_wheel_enabled(hwnd)
            && IsWindowVisible(hwnd).as_bool())
        .then(|| GetAncestor(hwnd, GA_PARENT).0 as isize))
    })
    .await
}

pub(super) async fn parent(app: &tauri::AppHandle) -> Result<Option<isize>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = unsafe {
            if let Some((parent, _)) = desktop(None) {
                // Create the workbench as a child so Tao keeps WS_CHILD when it shows the window.
                if AreDpiAwarenessContextsEqual(
                    GetWindowDpiAwarenessContext(parent),
                    GetThreadDpiAwarenessContext(),
                )
                .as_bool()
                {
                    Ok(Some(parent.0 as isize))
                } else {
                    Err("工作台和 Windows 桌面的 DPI 模式不一致".into())
                }
            } else {
                Ok(None)
            }
        };
        let _ = send.send(result);
    })
    .map_err(strerr)?;
    receive.await.map_err(strerr)?
}

#[cfg(test)]
#[path = "shell_tests.rs"]
mod tests;
