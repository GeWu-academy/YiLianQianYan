//! Public IVirtualDesktopManager only. Never change the user's active shell desktop.
use super::{
    identity::{self, error},
    isolation,
};
use std::collections::BTreeSet;
use windows::{
    core::{BOOL, GUID},
    Win32::{
        Foundation::{HWND, LPARAM},
        System::Com::*,
        UI::{
            Shell::{IVirtualDesktopManager, VirtualDesktopManager},
            WindowsAndMessaging::{EnumWindows, IsWindowVisible},
        },
    },
};
use yilian_backend::software::{DesktopChoice, SoftwareDesktops, SoftwareError, WindowIdentity};

fn id(guid: GUID) -> String {
    uuid::Uuid::from_u128(guid.to_u128()).to_string()
}
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn manager<T>(
    work: impl FnOnce(&IVirtualDesktopManager) -> Result<T, SoftwareError>,
) -> Result<T, SoftwareError> {
    if cfg!(test)
        || (cfg!(all(debug_assertions, feature = "native-browser-fixture"))
            && std::env::var_os("YILIAN_NATIVE_FIXTURE_ROOT").is_some())
    {
        return Err(error(
            "desktop_manager_unavailable",
            "隔离测试环境不连接用户的 Windows 任务视图",
        ));
    }
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|e| error("desktop_manager_unavailable", e))?;
        let _com = Apartment;
        let desktop: IVirtualDesktopManager =
            CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL).map_err(|_| {
                error(
                    "desktop_manager_unavailable",
                    "此会话无法连接 Windows 任务视图",
                )
            })?;
        work(&desktop)
    }
}

fn desktop_id(manager: &IVirtualDesktopManager, window: HWND) -> Result<String, SoftwareError> {
    unsafe { manager.GetWindowDesktopId(window) }
        .ok()
        .filter(|id| *id != GUID::zeroed())
        .map(id)
        .ok_or_else(|| {
            error(
                "desktop_manager_unavailable",
                "Windows 任务视图未报告此窗口的桌面",
            )
        })
}

pub(super) fn locations(
    parent: HWND,
    target: &WindowIdentity,
) -> Result<SoftwareDesktops, SoftwareError> {
    if isolation::is_target(target)? {
        return Ok(SoftwareDesktops {
            isolated: true,
            choices: vec![],
            reason: None,
        });
    }
    let hwnd = identity::verify(target)?;
    manager(|manager| {
        let host = desktop_id(manager, parent)?;
        let selected = desktop_id(manager, hwnd)?;
        let mut windows = Vec::<HWND>::new();
        unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
            if IsWindowVisible(window).as_bool() {
                (*(data.0 as *mut Vec<HWND>)).push(window);
            }
            true.into()
        }
        // Only ask Windows for the desktop ID. Do not read titles, pixels or content.
        unsafe { EnumWindows(Some(collect), LPARAM(&mut windows as *mut _ as isize)) }
            .map_err(|e| error("desktop_manager_unavailable", e))?;
        let mut ids = BTreeSet::from([host.clone(), selected.clone()]);
        for window in windows {
            if let Ok(id) = desktop_id(manager, window) {
                ids.insert(id);
            }
        }
        let mut choices: Vec<_> = ids
            .into_iter()
            .map(|id| DesktopChoice {
                host: id == host,
                selected: id == selected,
                id,
            })
            .collect();
        choices.sort_by_key(|item| !item.host);
        Ok(SoftwareDesktops {
            isolated: false,
            choices,
            reason: None,
        })
    })
    .or_else(|e| {
        Ok(SoftwareDesktops {
            isolated: false,
            choices: vec![],
            reason: Some(e.message),
        })
    })
}

pub(super) fn move_to(
    parent: HWND,
    target: &WindowIdentity,
    destination: &str,
) -> Result<(), SoftwareError> {
    let locations = locations(parent, target)?;
    let choice = locations
        .choices
        .iter()
        .find(|item| item.id == destination)
        .ok_or_else(|| error("desktop_unavailable", "目标桌面不可用，请重新读取桌面列表"))?;
    let guid = GUID::from_u128(
        uuid::Uuid::parse_str(destination)
            .map_err(|e| error("invalid_desktop", e))?
            .as_u128(),
    );
    if choice.selected {
        return Ok(());
    }
    manager(|manager| {
        let window = identity::verify(target)?;
        unsafe { manager.MoveWindowToDesktop(window, &guid) }.map_err(|e| {
            error(
                "desktop_move_refused",
                format!(
                    "Windows 拒绝跨进程移动。可按 Win + Tab 把窗口拖到目标桌面，再刷新核对。({:?})",
                    e.code()
                ),
            )
        })?;
        if !super::mount::wait_for_window_state(target, |window| {
            desktop_id(manager, window).is_ok_and(|id| id == destination)
        })? {
            return Err(SoftwareError::unknown(
                "Windows 尚未确认窗口已到达目标桌面，请在任务视图中核对",
            ));
        }
        Ok(())
    })
}

pub(super) fn away(parent: HWND, window: HWND) -> bool {
    manager(|manager| Ok(desktop_id(manager, parent)? != desktop_id(manager, window)?))
        .unwrap_or(false)
}
