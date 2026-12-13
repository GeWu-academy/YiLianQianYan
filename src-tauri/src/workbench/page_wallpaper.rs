//! Each extra page has its own opaque wallpaper sibling between Explorer and the cards.
//! Both siblings belong to this process. Explorer's icon view is never changed.
use super::gestures::MiddleClick;
use std::{cell::RefCell, rc::Rc};
use windows::{
    core::{w, Error, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, EndPaint, FillRect, GetSysColorBrush, InvalidateRect, PaintDesktop,
            ScreenToClient, COLOR_DESKTOP, PAINTSTRUCT,
        },
        System::{LibraryLoader::GetModuleHandleW, SystemServices::MK_MBUTTON},
        UI::{
            Shell::{DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
};

const CLASS: PCWSTR = w!("YiLianDesktopPageWallpaper");
const SUBCLASS: usize = 0x594C5047;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum PageInput {
    Focus,
    Menu(i32, i32),
    Toggle,
    Wheel(i16),
    IconWheel(i16),
}

struct PageEvents {
    board: HWND,
    input: RefCell<Rc<dyn Fn(PageInput)>>,
    middle: MiddleClick,
}

fn client_point(lparam: LPARAM) -> POINT {
    POINT {
        x: lparam.0 as i16 as i32,
        y: (lparam.0 >> 16) as i16 as i32,
    }
}

unsafe extern "system" fn wallpaper_event(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if matches!(
        message,
        WM_CANCELMODE
            | WM_CAPTURECHANGED
            | WM_LBUTTONDOWN
            | WM_RBUTTONDOWN
            | WM_CONTEXTMENU
            | WM_MOUSEWHEEL
    ) {
        let events = GetWindowLongPtrW(window, GWLP_USERDATA) as *const PageEvents;
        if !events.is_null() {
            (*events).middle.cancel();
        }
    }
    match message {
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            let dc = BeginPaint(window, &mut paint);
            if !PaintDesktop(dc).as_bool() {
                FillRect(dc, &paint.rcPaint, GetSysColorBrush(COLOR_DESKTOP));
            }
            let _ = EndPaint(window, &paint);
            LRESULT(0)
        }
        WM_ERASEBKGND => LRESULT(1),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_MBUTTONDOWN | WM_MOUSEMOVE | WM_MBUTTONUP => {
            let events = GetWindowLongPtrW(window, GWLP_USERDATA) as *const PageEvents;
            if !events.is_null() {
                let click = &(*events).middle;
                let point = client_point(lparam);
                match (message, wparam.0 as u32) {
                    (WM_MBUTTONDOWN, keys) if keys == MK_MBUTTON.0 => click.start(point),
                    (WM_MOUSEMOVE, keys) if keys == MK_MBUTTON.0 => click.moved(point),
                    (WM_MBUTTONUP, 0) if click.finish(point).is_some() => {
                        let input = Rc::clone(&(*events).input.borrow());
                        input(PageInput::Toggle);
                    }
                    _ => click.cancel(),
                }
            }
            LRESULT(0)
        }
        WM_MOUSEWHEEL => {
            use windows::Win32::System::SystemServices::{MK_CONTROL, MK_SHIFT};
            let delta = (wparam.0 >> 16) as i16;
            let gesture = match wparam.0 as u16 as u32 {
                keys if keys == MK_CONTROL.0 => PageInput::Wheel(delta),
                keys if keys == MK_SHIFT.0 => PageInput::IconWheel(delta),
                _ => return DefWindowProcW(window, message, wparam, lparam),
            };
            let events = GetWindowLongPtrW(window, GWLP_USERDATA) as *const PageEvents;
            if !events.is_null() {
                let input = Rc::clone(&(*events).input.borrow());
                input(gesture);
            }
            LRESULT(0)
        }
        WM_LBUTTONDOWN | WM_CONTEXTMENU => {
            let events = GetWindowLongPtrW(window, GWLP_USERDATA) as *const PageEvents;
            if events.is_null() {
                return LRESULT(0);
            }
            // A focus change can synchronously destroy this window and free its user data.
            let input = Rc::clone(&(*events).input.borrow());
            if message == WM_LBUTTONDOWN {
                input(PageInput::Focus);
            } else if lparam.0 != -1 {
                let mut point = client_point(lparam);
                if ScreenToClient((*events).board, &mut point).as_bool() {
                    input(PageInput::Menu(point.x, point.y));
                }
            }
            LRESULT(0)
        }
        WM_NCDESTROY => {
            let events = SetWindowLongPtrW(window, GWLP_USERDATA, 0) as *mut PageEvents;
            if !events.is_null() {
                let events = Box::from_raw(events);
                let _ = RemoveWindowSubclass(events.board, Some(board_event), SUBCLASS);
            }
            DefWindowProcW(window, message, wparam, lparam)
        }
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}

unsafe extern "system" fn board_event(
    board: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let layer = HWND(data as *mut _);
    match message {
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(board, Some(board_event), SUBCLASS);
            let _ = DestroyWindow(layer);
        }
        WM_WINDOWPOSCHANGED => {
            let _ = align(board, layer);
        }
        WM_SETTINGCHANGE | WM_DISPLAYCHANGE | WM_SYSCOLORCHANGE | WM_THEMECHANGED => {
            let _ = InvalidateRect(Some(layer), None, false);
        }
        _ => {}
    }
    DefSubclassProc(board, message, wparam, lparam)
}

unsafe fn installed(board: HWND) -> Option<HWND> {
    let mut data = 0;
    GetWindowSubclass(board, Some(board_event), SUBCLASS, Some(&mut data))
        .as_bool()
        .then_some(HWND(data as *mut _))
}

unsafe fn align(board: HWND, layer: HWND) -> windows::core::Result<()> {
    let parent = GetAncestor(board, GA_PARENT);
    if GetAncestor(layer, GA_PARENT) != parent {
        SetParent(layer, Some(parent))?;
    }
    let mut board_rect = RECT::default();
    let mut layer_rect = RECT::default();
    GetWindowRect(board, &mut board_rect)?;
    GetWindowRect(layer, &mut layer_rect)?;
    let visible = |hwnd| GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_VISIBLE.0 != 0;
    if board_rect == layer_rect
        && GetWindow(board, GW_HWNDNEXT).ok() == Some(layer)
        && visible(board) == visible(layer)
    {
        return Ok(());
    }
    let mut origin = POINT {
        x: board_rect.left,
        y: board_rect.top,
    };
    ScreenToClient(parent, &mut origin).ok()?;
    let visibility = if visible(board) {
        SWP_SHOWWINDOW
    } else {
        SWP_HIDEWINDOW
    };
    SetWindowPos(
        layer,
        Some(board),
        origin.x,
        origin.y,
        board_rect.right - board_rect.left,
        board_rect.bottom - board_rect.top,
        SWP_NOACTIVATE | visibility,
    )?;
    // Moving to another monitor can change the wallpaper even when the size is unchanged.
    let _ = InvalidateRect(Some(layer), None, false);
    Ok(())
}

/// Called by the workbench UI thread while projecting the host onto an Explorer desktop.
pub(super) unsafe fn refresh(board: HWND) -> windows::core::Result<()> {
    if let Some(layer) = installed(board) {
        align(board, layer)?;
    }
    Ok(())
}

pub(super) unsafe fn configure(
    board: HWND,
    separate_page: bool,
    input: impl Fn(PageInput) + 'static,
) -> windows::core::Result<()> {
    if let Some(layer) = installed(board) {
        if separate_page {
            // The native window stays in place. Its input policy can change
            // while a popup closes or a desktop drag finishes.
            let events = GetWindowLongPtrW(layer, GWLP_USERDATA) as *const PageEvents;
            (*events).middle.cancel();
            (*events).input.replace(Rc::new(input));
            return align(board, layer);
        }
        return DestroyWindow(layer);
    }
    if !separate_page {
        return Ok(());
    }
    let instance = GetModuleHandleW(None)?.into();
    let mut class = WNDCLASSW::default();
    if GetClassInfoW(Some(instance), CLASS, &mut class).is_err() {
        class = WNDCLASSW {
            hInstance: instance,
            lpszClassName: CLASS,
            lpfnWndProc: Some(wallpaper_event),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return Err(Error::from_win32());
        }
    }
    let layer = CreateWindowExW(
        WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
        CLASS,
        PCWSTR::null(),
        WS_CHILD,
        0,
        0,
        0,
        0,
        Some(GetAncestor(board, GA_PARENT)),
        None,
        Some(instance),
        None,
    )?;
    let events = Box::new(PageEvents {
        board,
        input: RefCell::new(Rc::new(input)),
        middle: MiddleClick::default(),
    });
    SetWindowLongPtrW(layer, GWLP_USERDATA, Box::into_raw(events) as isize);
    let result = SetWindowSubclass(board, Some(board_event), SUBCLASS, layer.0 as usize)
        .ok()
        .and_then(|_| align(board, layer));
    if result.is_err() {
        let _ = DestroyWindow(layer);
    }
    result
}

#[cfg(test)]
#[path = "page_wallpaper/tests.rs"]
mod tests;
