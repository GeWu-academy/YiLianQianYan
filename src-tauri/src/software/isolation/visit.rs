//! Only the explicit "进入隔离桌面" action may change the input desktop.
use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use windows::{
    core::w,
    Win32::{
        Foundation::{LPARAM, LRESULT, POINT, RECT, WPARAM},
        UI::Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VK_HOME,
        },
        UI::Shell::{DefSubclassProc, SetWindowSubclass},
    },
};

static VISITING: AtomicBool = AtomicBool::new(false);
const RETURN_REQUEST: u32 = WM_APP + 6;

// Alt+F4 can send WM_CLOSE synchronously, bypassing the message pump.
// Keep the only return control alive until Windows accepts the return request.
unsafe extern "system" fn return_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if message == WM_CLOSE {
        let _ = PostMessageW(Some(hwnd), RETURN_REQUEST, WPARAM(0), LPARAM(0));
        return LRESULT(0);
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}

#[cfg(test)]
#[test]
fn return_control_exists_on_the_private_desktop_before_switching() {
    on_desktop(true, || unsafe {
        let button = return_button()?;
        assert!(isolated(button));
        assert!(IsWindowVisible(button).as_bool());
        DestroyWindow(button).unwrap();
        Ok(())
    })
    .unwrap();
    assert!(!active());
}
struct Visit;
impl Drop for Visit {
    fn drop(&mut self) {
        VISITING.store(false, Ordering::Release);
    }
}
pub(crate) fn active() -> bool {
    VISITING.load(Ordering::Acquire)
}

pub(crate) fn enter(parent: HWND, target: &WindowIdentity) -> Result<(), SoftwareError> {
    if cfg!(test)
        || (cfg!(all(debug_assertions, feature = "native-browser-fixture"))
            && std::env::var_os("YILIAN_NATIVE_FIXTURE_ROOT").is_some())
    {
        return Err(error(
            "desktop_switch_disabled",
            "测试环境不会切换当前用户的桌面",
        ));
    }
    let home = owning_desktop(parent)?;
    if home == name() || !is_target(target)? {
        return Err(error("desktop_unavailable", "仅可进入已核实的隔离桌面"));
    }
    if VISITING.swap(true, Ordering::AcqRel) {
        return Err(error("desktop_busy", "隔离桌面正在使用"));
    }
    let guard = Visit;
    let target = target.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("software-desktop-return".into())
        .spawn(move || {
            let _guard = guard;
            let result = on_desktop(false, || unsafe {
                let source = Desktop(
                    OpenInputDesktop(
                        DESKTOP_CONTROL_FLAGS(0),
                        false,
                        DESKTOP_ACCESS_FLAGS(DESKTOP_READOBJECTS.0 | DESKTOP_SWITCHDESKTOP.0),
                    )
                    .map_err(|e| error("desktop_unavailable", e))?,
                );
                if desktop_name(source.0)? != home {
                    return Err(error(
                        "desktop_unavailable",
                        "当前输入桌面已变化，请回到主窗口重试",
                    ));
                }
                let destination =
                    existing().ok_or_else(|| error("desktop_unavailable", "隔离桌面已关闭"))?;
                let window = identity::verify(&target)?;
                if !isolated(window) {
                    return Err(error("target_changed", "原窗口已关闭"));
                }
                // The isolated desktop has no Explorer taskbar. An explicit visit
                // should let the user reach a minimized or tray-hidden target.
                if super::super::dock::in_background(window) {
                    let _ = ShowWindowAsync(window, SW_RESTORE);
                    if !super::super::mount::wait_for_window_state(&target, |handle| {
                        !super::super::dock::in_background(handle)
                    })? {
                        return Err(error(
                            "desktop_target_hidden",
                            "软件没有恢复可见窗口，已留在当前桌面",
                        ));
                    }
                }
                let button = return_button()?;
                if let Err(e) = SwitchDesktop(destination.0) {
                    let _ = DestroyWindow(button);
                    return Err(error("desktop_switch_failed", e));
                }
                let hotkey = RegisterHotKey(
                    Some(button),
                    1,
                    MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
                    VK_HOME.0.into(),
                )
                .is_ok();
                if hotkey {
                    let _ = SetWindowTextW(button, w!("← 返回主桌面  Ctrl+Alt+Home"));
                }
                let timer = SetTimer(Some(button), 2, 650, None);
                let _ = SetForegroundWindow(window);
                let _ = tx.send(Ok(()));
                let mut msg = MSG::default();
                loop {
                    let status = GetMessageW(&mut msg, None, 0, 0).0;
                    let back = status <= 0
                        || (msg.hwnd == button
                            && (matches!(
                                msg.message,
                                WM_LBUTTONUP | WM_CLOSE | RETURN_REQUEST | WM_HOTKEY
                            ) || (msg.message == WM_TIMER
                                && msg.wParam.0 == timer
                                && (!IsWindow(Some(window)).as_bool()
                                    || GetWindowThreadProcessId(window, None) == 0))
                                || (msg.message == WM_KEYUP
                                    && matches!(msg.wParam.0, 13 | 27 | 32))));
                    if back {
                        if SwitchDesktop(source.0).is_ok() {
                            break;
                        }
                        let _ = SetWindowTextW(button, w!("返回失败，点此重试"));
                        continue;
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                if hotkey {
                    let _ = UnregisterHotKey(Some(button), 1);
                }
                if timer != 0 {
                    let _ = KillTimer(Some(button), timer);
                }
                let _ = DestroyWindow(button);
                Ok(())
            });
            if let Err(e) = result {
                let _ = tx.send(Err(e));
            }
        })
        .map_err(|e| error("desktop_worker_failed", e))?;
    rx.recv()
        .map_err(|_| error("desktop_worker_failed", "隔离桌面未能启动"))?
}

unsafe fn return_button() -> Result<HWND, SoftwareError> {
    let x = (GetSystemMetrics(SM_CXSCREEN) - 276).max(0) / 2;
    let button = CreateWindowExW(
        WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        w!("BUTTON"),
        w!("←  返回主桌面"),
        WS_POPUP | WS_VISIBLE,
        x,
        12,
        276,
        44,
        None,
        None,
        None,
        None,
    )
    .map_err(|e| error("desktop_return_unavailable", e))?;
    let mut rect = RECT::default();
    if !IsWindowVisible(button).as_bool()
        || GetWindowRect(button, &mut rect).is_err()
        || rect.right <= rect.left
        || rect.bottom <= rect.top
        || WindowFromPoint(POINT {
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
        }) != button
        || !SetWindowSubclass(button, Some(return_proc), 1, 0).as_bool()
    {
        let _ = DestroyWindow(button);
        return Err(error(
            "desktop_return_unavailable",
            "无法显示返回按钮，未切换桌面",
        ));
    }
    Ok(button)
}
