use windows::{
    core::{w, Interface, PCWSTR},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::{GetWindowRgnBox, NULLREGION},
        System::Variant::{VariantClear, VT_I4},
        UI::{
            Accessibility::{AccessibleObjectFromWindow, IAccessible},
            WindowsAndMessaging::{
                FindWindowExW, GetAncestor, GetPropW, GetWindowRect, IsWindowVisible, RemovePropW,
                SetPropW, WindowFromPoint, CHILDID_SELF, GA_PARENT, OBJID_CLIENT,
            },
        },
    },
};

#[cfg(test)]
#[path = "hit_tests.rs"]
mod tests;

pub(super) enum Target {
    Background,
    IconList(HWND),
}

unsafe fn contains(window: HWND, point: POINT) -> bool {
    let mut area = RECT::default();
    GetWindowRect(window, &mut area).is_ok()
        && (area.left..area.right).contains(&point.x)
        && (area.top..area.bottom).contains(&point.y)
}

const EMPTY_READY: PCWSTR = w!("YiLianQianYan.EmptyLayoutReady");

pub(in crate::workbench) unsafe fn set_empty_ready(board: HWND, ready: bool) {
    if ready {
        let _ = SetPropW(
            board,
            EMPTY_READY,
            Some(windows::Win32::Foundation::HANDLE(board.0)),
        );
    } else {
        let _ = RemovePropW(board, EMPTY_READY);
    }
}

pub(super) unsafe fn target(board: HWND, point: POINT) -> Option<Target> {
    if !IsWindowVisible(board).as_bool() || !contains(board, point) {
        return None;
    }
    // The initial WebView and a loaded layout with no cards both have an
    // empty region. Only the second one has a mounted gesture listener.
    let region = GetWindowRgnBox(board, &mut RECT::default());
    if region.0 == 0 || (region == NULLREGION && GetPropW(board, EMPTY_READY).is_invalid()) {
        return None;
    }
    let hit = WindowFromPoint(point);
    let host = GetAncestor(board, GA_PARENT);
    if host.is_invalid() || hit.is_invalid() {
        return None;
    }
    let parent = GetAncestor(hit, GA_PARENT);
    // Ignore unrelated windows and the workbench's cards, editors and menus.
    if hit != host && parent != host && GetAncestor(parent, GA_PARENT) != host {
        return None;
    }
    let view = FindWindowExW(Some(host), None, w!("SHELLDLL_DefView"), PCWSTR::null()).ok()?;
    if hit == host || hit == view {
        return Some(Target::Background);
    }
    let list = FindWindowExW(Some(view), None, w!("SysListView32"), PCWSTR::null()).ok()?;
    (hit == list).then_some(Target::IconList(list))
}

pub(super) unsafe fn wheel_target(board: HWND, point: POINT) -> bool {
    target(board, point).is_some() || wallpaper_target(board, point)
}

pub(super) unsafe fn wallpaper_target(board: HWND, point: POINT) -> bool {
    let host = GetAncestor(board, GA_PARENT);
    if host.is_invalid() || !IsWindowVisible(board).as_bool() || !contains(board, point) {
        return false;
    }
    FindWindowExW(
        Some(host),
        None,
        w!("YiLianDesktopPageWallpaper"),
        PCWSTR::null(),
    )
    .ok()
        == Some(WindowFromPoint(point))
}

#[derive(Default)]
pub(super) struct ListHitTest(Option<(HWND, IAccessible)>);

impl ListHitTest {
    pub(super) unsafe fn blank_click(&mut self, board: HWND, origin: POINT, point: POINT) -> bool {
        let mut blank = |at| match target(board, at) {
            Some(Target::Background) => true,
            Some(Target::IconList(list)) => self.blank(list, at),
            None => false,
        };
        blank(origin) && (origin == point || blank(point))
    }

    pub(super) unsafe fn blank(&mut self, list: HWND, point: POINT) -> bool {
        self.hit_icon(list, point) == Some(false)
    }

    pub(super) unsafe fn hit_icon(&mut self, list: HWND, point: POINT) -> Option<bool> {
        if !contains(list, point) {
            return None;
        }
        if self.0.as_ref().map(|(hwnd, _)| *hwnd) != Some(list) {
            let mut raw = std::ptr::null_mut();
            if AccessibleObjectFromWindow(list, OBJID_CLIENT.0 as u32, &IAccessible::IID, &mut raw)
                .is_err()
                || raw.is_null()
            {
                return None;
            }
            self.0 = Some((list, IAccessible::from_raw(raw)));
        }
        let (_, object) = self.0.as_ref().unwrap();
        let Ok(mut child) = object.accHitTest(point.x, point.y) else {
            self.0 = None;
            return None;
        };
        // A child ID or dispatch object is an icon. Only the list itself is empty space.
        let value = &*child.Anonymous.Anonymous;
        let icon = match value.vt {
            VT_I4 => Some(value.Anonymous.lVal != CHILDID_SELF as i32),
            windows::Win32::System::Variant::VT_DISPATCH => Some(true),
            _ => None,
        };
        let _ = VariantClear(&mut child);
        icon
    }
}
