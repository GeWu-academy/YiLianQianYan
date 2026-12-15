//! Verify every move with IVirtualDesktopManager. Never switch the active shell desktop.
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
            WindowsAndMessaging::{
                EnumWindows, IsIconic, IsWindowVisible, ShowWindowAsync, SW_SHOWNOACTIVATE,
            },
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

// Visible HWNDs do not cover empty desktops. Explorer publishes an optional,
// ordered GUID list. Use it only when the host is in the same shell session.
fn shell_ids(bytes: &[u8], host: &str) -> Vec<String> {
    if bytes.len() % 16 != 0 {
        return Vec::new();
    }
    let mut ids = Vec::new();
    for chunk in bytes.chunks_exact(16) {
        let guid = uuid::Uuid::from_bytes_le(chunk.try_into().unwrap());
        if !guid.is_nil() {
            ids.push(guid.to_string());
        }
    }
    if ids.iter().any(|x| x == host) {
        ids
    } else {
        Vec::new()
    }
}

fn task_view_order(host: &str) -> Vec<String> {
    use windows::{
        core::w,
        Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_BINARY},
    };
    let mut bytes = [0u8; 4096];
    let mut len = bytes.len() as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops"),
            w!("VirtualDesktopIDs"),
            RRF_RT_REG_BINARY,
            None,
            Some(bytes.as_mut_ptr().cast()),
            Some(&mut len),
        )
    };
    if result.is_ok() {
        shell_ids(&bytes[..len as usize], host)
    } else {
        Vec::new()
    }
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
        let host = desktop_id(manager, parent).map_err(|_| {
            error(
                "desktop_manager_unavailable",
                "请显示忆涟千言主窗口，然后重新读取桌面。",
            )
        })?;
        // A tray window has no Task View entry. This must not hide valid destinations.
        let selected = desktop_id(manager, hwnd).ok();
        let mut windows = Vec::<HWND>::new();
        unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
            if IsWindowVisible(window).as_bool() {
                (*(data.0 as *mut Vec<HWND>)).push(window);
            }
            true.into()
        }
        // Only ask Windows for the desktop ID. Do not read titles, pixels or content.
        let order = task_view_order(&host);
        if order.is_empty() {
            unsafe { EnumWindows(Some(collect), LPARAM(&mut windows as *mut _ as isize)) }
                .map_err(|e| error("desktop_manager_unavailable", e))?;
        }
        let mut ids = BTreeSet::from([host.clone()]);
        ids.extend(selected.iter().cloned());
        ids.extend(order.iter().cloned());
        for window in windows {
            if let Ok(id) = desktop_id(manager, window) {
                ids.insert(id);
            }
        }
        let mut choices: Vec<_> = ids
            .into_iter()
            .map(|id| DesktopChoice {
                host: id == host,
                selected: selected.as_ref() == Some(&id),
                id,
            })
            .collect();
        choices.sort_by_key(|item| {
            (
                !item.host,
                order
                    .iter()
                    .position(|x| *x == item.id)
                    .unwrap_or(usize::MAX),
            )
        });
        Ok(SoftwareDesktops {
            isolated: false,
            choices,
            reason: selected.is_none().then(|| {
                if unsafe { IsWindowVisible(hwnd).as_bool() } {
                    "Windows 尚未识别窗口位置。选择目标后会重新核对。".into()
                } else {
                    "窗口已隐藏。选择目标后将先恢复窗口，再移动到所选桌面。".into()
                }
            }),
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
    if locations.isolated || locations.choices.is_empty() {
        return Err(error(
            "desktop_unavailable",
            locations
                .reason
                .unwrap_or_else(|| "隔离桌面的窗口不能直接移动至任务视图".into()),
        ));
    }
    let create = destination == "new";
    if !create && !locations.choices.iter().any(|item| item.id == destination) {
        return Err(error(
            "desktop_unavailable",
            "目标桌面不可用，请重新读取桌面列表",
        ));
    }
    manager(|manager| {
        let window = identity::verify(target)?;
        if unsafe { !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() } {
            if super::recovery::wechat(target) {
                super::recovery::wake(target)?;
            } else {
                let _ = unsafe { ShowWindowAsync(window, SW_SHOWNOACTIVATE) };
            }
            if !super::mount::wait_for_window_state(target, |hwnd| unsafe {
                IsWindowVisible(hwnd).as_bool()
                    && !IsIconic(hwnd).as_bool()
                    && desktop_id(manager, hwnd).is_ok()
            })? {
                return Err(error("desktop_window_hidden","窗口未出现在任务视图。请从系统托盘打开软件主窗口，再点「重新读取」或「重新选择窗口」。"));
            }
        }
        let window = identity::verify(target)?;
        let current=desktop_id(manager,window).map_err(|_|error("desktop_window_unknown","此窗口未出现在任务视图。请重新选择软件主窗口，或在 Win + Tab 中检查窗口是否已固定到所有桌面。"))?;
        if current == destination {
            return Ok(());
        }
        let guid = if create {
            let raw = shell_call(|| {
                winvd::create_desktop()
                    .ok()?
                    .get_id()
                    .ok()
                    .map(|g| g.to_u128())
            })
            .ok_or_else(|| {
                error(
                    "desktop_create_failed",
                    "Windows 未确认新桌面。按 Win + Tab 查看或新建桌面，再回来选择。",
                )
            })?;
            GUID::from_u128(raw)
        } else {
            GUID::from_u128(
                uuid::Uuid::parse_str(destination)
                    .map_err(|e| error("invalid_desktop", e))?
                    .as_u128(),
            )
        };
        let expected = id(guid);
        let window = identity::verify(target)?;
        if let Err(reason) = unsafe { manager.MoveWindowToDesktop(window, &guid) } {
            // Explorer can move another process's view even when the public HWND
            // method refuses a cross-process call. Bind to the approved GUID, never its index.
            if reason.code().0 as u32 != 0x80070005
                || identity::verify(target)? != window
                || !shell_move(window, guid)
            {
                if create {
                    return Err(error(
                        "desktop_created_not_moved",
                        "已创建新桌面，窗口未移入。请重新读取并选择已创建的桌面。",
                    ));
                }
                return Err(error("desktop_move_refused",format!(
                    "系统未允许自动移动。按 Win + Tab 将窗口拖到目标桌面，回到这里将自动核对。({:?})",reason.code())));
            }
        }
        if !super::mount::wait_for_window_state(target, |window| {
            desktop_id(manager, window).is_ok_and(|id| id == expected)
        })? {
            return Err(SoftwareError::unknown(
                "Windows 尚未确认窗口已到达目标桌面，请在任务视图中核对",
            ));
        }
        Ok(())
    })
}

// winvd caches its Explorer COM views per thread. Keep their apartment alive
// for the process lifetime instead of reusing a proxy after CoUninitialize.
fn shell_call<T: Send + 'static>(job: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    use std::sync::{mpsc, OnceLock};
    type Request = Box<dyn FnOnce() + Send>;
    static WORKER: OnceLock<mpsc::Sender<Request>> = OnceLock::new();
    let sender = WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Request>();
        std::thread::spawn(move || {
            if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
                return;
            }
            let _apartment = Apartment;
            for request in rx {
                request();
            }
        });
        tx
    });
    let (tx, rx) = mpsc::channel();
    sender
        .send(Box::new(move || {
            let _ = tx.send(job());
        }))
        .ok()?;
    rx.recv().ok().flatten()
}

fn shell_move(window: HWND, guid: GUID) -> bool {
    let raw = window.0 as usize;
    shell_call(move || {
        let handle = windows_vd::Win32::Foundation::HWND(raw as _);
        let id = windows_vd::core::GUID::from_u128(guid.to_u128());
        winvd::move_window_to_desktop(id, &handle).ok()
    })
    .is_some()
}

pub(super) fn away(parent: HWND, window: HWND) -> bool {
    manager(|manager| Ok(desktop_id(manager, parent)? != desktop_id(manager, window)?))
        .unwrap_or(false)
}

#[cfg(test)]
#[test]
fn explorer_desktops_include_empty_windows_in_shell_order_only_for_current_host() {
    let host = uuid::Uuid::new_v4();
    let other = uuid::Uuid::new_v4();
    let ids = [other.to_bytes_le(), host.to_bytes_le()].concat();
    assert_eq!(
        shell_ids(&ids, &host.to_string()),
        vec![other.to_string(), host.to_string()]
    );
    assert!(shell_ids(&ids, "missing").is_empty());
    assert!(shell_ids(&ids[1..], &host.to_string()).is_empty());
}
