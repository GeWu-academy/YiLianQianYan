//! A Win32 desktop for new GUI instances. No process injection, shell replacement,
//! change to the input desktop on launch, or transfer of an existing HWND.
use super::identity::{self, error};
use sha2::{Digest, Sha256};
use std::{
    os::windows::ffi::OsStrExt,
    sync::OnceLock,
    time::{Duration, Instant},
};
use windows::{
    core::{HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM},
        System::{StationsAndDesktops::*, Threading::*},
        UI::WindowsAndMessaging::*,
    },
};
use yilian_backend::software::{Registration, SoftwareError, WindowCandidate, WindowIdentity};

const ACCESS: u32 = DESKTOP_READOBJECTS.0
    | DESKTOP_WRITEOBJECTS.0
    | DESKTOP_ENUMERATE.0
    | DESKTOP_CREATEWINDOW.0
    | DESKTOP_CREATEMENU.0
    | DESKTOP_SWITCHDESKTOP.0;

fn name() -> &'static str {
    static NAME: OnceLock<String> = OnceLock::new();
    NAME.get_or_init(|| {
        let scope = std::env::var_os("YILIAN_DATA_DIR").unwrap_or_default();
        let digest = Sha256::digest(scope.as_encoded_bytes());
        format!("YiLian-{:x}", digest)
    })
}

pub(super) struct Desktop(pub HDESK);
impl Drop for Desktop {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseDesktop(self.0);
        }
    }
}

pub(super) fn existing() -> Option<Desktop> {
    unsafe {
        OpenDesktopW(
            &HSTRING::from(name()),
            DESKTOP_CONTROL_FLAGS(0),
            false,
            ACCESS,
        )
        .ok()
        .map(Desktop)
    }
}

fn desktop_name(desktop: HDESK) -> Result<String, SoftwareError> {
    let mut buf = [0u16; 256];
    unsafe {
        GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(buf.as_mut_ptr().cast()),
            size_of_val(&buf) as u32,
            None,
        )
        .map_err(|e| error("desktop_unavailable", e))?;
    }
    Ok(String::from_utf16_lossy(
        &buf[..buf.iter().position(|c| *c == 0).unwrap_or(buf.len())],
    ))
}

fn owning_desktop(hwnd: HWND) -> Result<String, SoftwareError> {
    unsafe {
        let thread = GetWindowThreadProcessId(hwnd, None);
        if thread == 0 {
            return Err(error("window_closed", "窗口已关闭"));
        }
        desktop_name(GetThreadDesktop(thread).map_err(|e| error("desktop_unavailable", e))?)
    }
}

pub(super) fn isolated(hwnd: HWND) -> bool {
    // Windows can withhold the desktop handle of a foreign GUI thread even
    // after we attach. Check our own verified desktop and this HWND's membership.
    unsafe {
        GetWindowThreadProcessId(hwnd, None) != 0
            && GetThreadDesktop(GetCurrentThreadId())
                .is_ok_and(|desktop| desktop_name(desktop).is_ok_and(|value| value == name()))
    }
}

fn on_desktop<T: Send>(
    create: bool,
    action: impl FnOnce() -> Result<T, SoftwareError> + Send,
) -> Result<T, SoftwareError> {
    std::thread::scope(|threads| {
        threads
            .spawn(move || unsafe {
                let original = GetThreadDesktop(GetCurrentThreadId())
                    .map_err(|e| error("desktop_unavailable", e))?;
                let desktop = if create {
                    Desktop(
                        CreateDesktopW(
                            &HSTRING::from(name()),
                            PCWSTR::null(),
                            None,
                            DESKTOP_CONTROL_FLAGS(0),
                            ACCESS,
                            None,
                        )
                        .map_err(|e| error("desktop_create_failed", e))?,
                    )
                } else {
                    existing().ok_or_else(|| error("desktop_unavailable", "隔离桌面已关闭"))?
                };
                SetThreadDesktop(desktop.0).map_err(|e| error("desktop_unavailable", e))?;
                let result = action();
                let _ = SetThreadDesktop(original);
                result
            })
            .join()
            .map_err(|_| error("desktop_worker_failed", "隔离桌面线程已停止"))?
    })
}

// GetClassNameW can succeed for an HWND on another desktop on one call and fail
// on the next. Use membership for routing, then verify the entire identity on
// the worker which will actually make the UIA calls.
fn contains_window(desktop: HDESK, hwnd: HWND) -> bool {
    struct Lookup {
        hwnd: HWND,
        found: bool,
    }
    unsafe extern "system" fn visit(window: HWND, arg: LPARAM) -> windows::core::BOOL {
        let lookup = &mut *(arg.0 as *mut Lookup);
        lookup.found |= lookup.hwnd == window;
        (!lookup.found).into()
    }
    let mut lookup = Lookup { hwnd, found: false };
    unsafe {
        let _ = EnumDesktopWindows(
            Some(desktop),
            Some(visit),
            LPARAM((&mut lookup as *mut Lookup) as isize),
        );
    }
    lookup.found
}

/// Bind only a fresh worker to the target's desktop before initializing COM/UIA.
pub(super) fn for_target<T: Send>(
    target: &WindowIdentity,
    action: impl FnOnce() -> Result<T, SoftwareError> + Send,
) -> Result<T, SoftwareError> {
    let handle = identity::handle(target)?;
    if let Some(desktop) = existing() {
        if contains_window(desktop.0, handle) {
            return on_desktop(false, || {
                if !isolated(identity::verify(target)?) {
                    return Err(error("target_changed", "目标窗口不在隔离桌面"));
                }
                action()
            });
        }
    }
    identity::verify(target)?;
    action()
}

pub(super) fn is_target(target: &WindowIdentity) -> Result<bool, SoftwareError> {
    for_target(target, || identity::verify(target).map(isolated))
}

pub(super) fn discover(registration: &Registration) -> Result<Vec<WindowCandidate>, SoftwareError> {
    if existing().is_none() {
        return Ok(Vec::new());
    }
    on_desktop(false, || {
        identity::discover(
            &registration.config.executable,
            registration.config.adapter == "wechat",
        )
    })
}

pub(super) fn launch(registration: &Registration) -> Result<WindowCandidate, SoftwareError> {
    let exe = identity::canonical_executable(&registration.config.executable)?;
    on_desktop(true, move || unsafe {
        let mut desktop: Vec<u16> = name().encode_utf16().chain(Some(0)).collect();
        let executable: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(desktop.as_mut_ptr()),
            ..Default::default()
        };
        let mut child = PROCESS_INFORMATION::default();
        CreateProcessW(
            PCWSTR(executable.as_ptr()),
            None,
            None,
            None,
            false,
            PROCESS_CREATION_FLAGS(0),
            None,
            PCWSTR::null(),
            &startup,
            &mut child,
        )
        .map_err(|e| error("launch_failed", e))?;
        let mut created = FILETIME::default();
        let result = GetProcessTimes(
            child.hProcess,
            &mut created,
            &mut FILETIME::default(),
            &mut FILETIME::default(),
            &mut FILETIME::default(),
        );
        let _ = CloseHandle(child.hThread);
        let _ = CloseHandle(child.hProcess);
        result.map_err(|_| {
            SoftwareError::unknown("隔离实例已启动，但无法核实创建时间。请重新查找窗口")
        })?;
        let started = ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64;
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            // A just-created desktop can contain no windows at all until the child
            // initializes USER32. EnumWindows can return false during that interval.
            let windows = match identity::discover(
                &registration.config.executable,
                registration.config.adapter == "wechat",
            ) {
                Ok(windows) => windows,
                Err(e) if e.code == "window_discovery_failed" && Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                }
                Err(e) => {
                    return Err(SoftwareError::unknown(format!(
                        "隔离实例已启动，请重新查找窗口（{e}）"
                    )))
                }
            };
            let mut found = windows.into_iter().filter(|c| {
                c.identity.pid == child.dwProcessId && c.identity.process_started_at == started
            });
            if let Some(candidate) = found.next() {
                if found.next().is_some() {
                    return Err(SoftwareError::unknown(
                        "隔离桌面中出现多个窗口，请重新查找并选择",
                    ));
                }
                if identity::verify(&candidate.identity).is_ok_and(isolated) {
                    return Ok(candidate);
                }
            }
            if Instant::now() >= deadline {
                return Err(SoftwareError::unknown(
                    "未找到可核实的隔离窗口。请重新查找，单实例软件可能已转给原进程",
                ));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    })
}

#[path = "isolation/visit.rs"]
mod visit;
pub(super) use visit::{active as visiting, enter};
