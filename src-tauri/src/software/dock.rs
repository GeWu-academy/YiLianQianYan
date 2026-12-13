//! Align the application's own top-level window without coupling its input queue to the host.
use super::{geometry::physical_viewport, identity::error};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT},
    Graphics::Gdi::ClientToScreen,
    UI::WindowsAndMessaging::*,
};
use yilian_backend::software::{SoftwareError, Viewport};

pub(super) fn in_background(hwnd: HWND) -> bool {
    unsafe { IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() }
}

unsafe fn topmost(hwnd: HWND) -> bool {
    GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TOPMOST.0 as isize != 0
}

// Swap the pair only when doing so cannot move an unrelated window across either.
pub(super) fn swap_adjacent(front: HWND, back: HWND) -> Result<bool, SoftwareError> {
    unsafe {
        if topmost(front) || topmost(back) || GetWindow(front, GW_HWNDNEXT).ok() != Some(back) {
            return Ok(false);
        }
        SetWindowPos(
            front,
            Some(back),
            0,
            0,
            0,
            0,
            SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOMOVE | SWP_NOSIZE,
        )
        .map_err(|e| error("window_position_failed", e))?;
    }
    Ok(true)
}

pub(super) fn above_host(host: HWND, hwnd: HWND) -> bool {
    struct Pair {
        host: HWND,
        target: HWND,
        target_first: bool,
    }
    unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> windows::core::BOOL {
        let pair = &mut *(data.0 as *mut Pair);
        pair.target_first = window == pair.target;
        (window != pair.host && !pair.target_first).into()
    }
    unsafe {
        if GetWindow(host, GW_HWNDPREV).ok() == Some(hwnd) {
            return true;
        }
        // Owned popups and unrelated foreground apps can legitimately be above both.
        let mut pair = Pair {
            host,
            target: hwnd,
            target_first: false,
        };
        let _ = EnumWindows(Some(visit), LPARAM(&mut pair as *mut Pair as isize));
        pair.target_first
    }
}

pub(super) fn align(
    host: HWND,
    hwnd: HWND,
    viewport: Viewport,
    reveal: bool,
) -> Result<(RECT, bool), SoftwareError> {
    let (x, y, width, height) = physical_viewport(host, viewport)?;
    let mut origin = POINT { x, y };
    unsafe {
        ClientToScreen(host, &mut origin)
            .ok()
            .map_err(|e| error("host_bounds_unavailable", e))?;
        let bounds = RECT {
            left: origin.x,
            top: origin.y,
            right: origin.x + width,
            bottom: origin.y + height,
        };
        let mut current = RECT::default();
        GetWindowRect(hwnd, &mut current).map_err(|e| error("window_state_unavailable", e))?;
        let mut flags = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
        if current.left == bounds.left && current.top == bounds.top {
            flags |= SWP_NOMOVE;
        }
        if current.right - current.left == width && current.bottom - current.top == height {
            flags |= SWP_NOSIZE;
        }
        if reveal && !IsWindowVisible(hwnd).as_bool() {
            flags |= SWP_SHOWWINDOW;
        }
        // Insert immediately above the host, without overtaking other applications or
        // promoting the target into the always-on-top band. Leave its popups above it.
        let previous = GetWindow(host, GW_HWNDPREV).unwrap_or_default();
        let insert_after = if previous == hwnd
            || topmost(hwnd)
            || above_host(host, hwnd)
            || swap_adjacent(host, hwnd)?
        {
            flags |= SWP_NOZORDER;
            None
        } else if topmost(host) {
            return Err(error(
                "window_position_failed",
                "工作台置顶时无法挂载普通窗口",
            ));
        } else if previous.is_invalid() || topmost(previous) {
            // HWND_TOP may be ignored without permission to change foreground.
            // Stage the pair in the normal band, then swap only these two neighbors.
            Some(host)
        } else {
            Some(previous)
        };
        if !flags.contains(SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER) || flags.contains(SWP_SHOWWINDOW)
        {
            SetWindowPos(hwnd, insert_after, origin.x, origin.y, width, height, flags)
                .map_err(|e| error("window_position_failed", e))?;
        }
        Ok((bounds, insert_after == Some(host)))
    }
}

pub(super) fn at_bounds(host: HWND, hwnd: HWND, bounds: RECT) -> bool {
    let mut actual = RECT::default();
    unsafe {
        GetWindowRect(hwnd, &mut actual).is_ok()
            && actual == bounds
            && !in_background(hwnd)
            && above_host(host, hwnd)
    }
}

pub(super) fn restore(
    hwnd: HWND,
    saved: &WINDOWPLACEMENT,
    visible: bool,
) -> Result<(), SoftwareError> {
    let mut placement = *saved;
    placement.flags |= WPF_ASYNCWINDOWPLACEMENT;
    if placement.showCmd == SW_SHOWNORMAL.0 as u32 {
        placement.showCmd = if visible { SW_SHOWNOACTIVATE } else { SW_HIDE }.0 as u32;
    }
    unsafe {
        SetWindowPlacement(hwnd, &placement).map_err(|e| SoftwareError::unknown(e.to_string()))?;
        if !visible && placement.showCmd != SW_HIDE.0 as u32 {
            SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_ASYNCWINDOWPOS
                    | SWP_HIDEWINDOW
                    | SWP_NOACTIVATE
                    | SWP_NOZORDER
                    | SWP_NOSIZE
                    | SWP_NOMOVE,
            )
            .map_err(|e| SoftwareError::unknown(e.to_string()))?;
        }
    }
    Ok(())
}

pub(super) fn restored(hwnd: HWND, saved: &WINDOWPLACEMENT, visible: bool) -> bool {
    let mut current = WINDOWPLACEMENT {
        length: saved.length,
        ..Default::default()
    };
    unsafe {
        GetWindowPlacement(hwnd, &mut current).is_ok()
            && current.rcNormalPosition == saved.rcNormalPosition
            && current.showCmd == saved.showCmd
            && IsWindowVisible(hwnd).as_bool() == visible
    }
}
