use super::Wake;
use std::{
    cell::RefCell,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    },
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetAncestor, GetWindowThreadProcessId, EVENT_OBJECT_REORDER, EVENT_OBJECT_SHOW,
            EVENT_SYSTEM_FOREGROUND, GA_PARENT, OBJID_CLIENT, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT,
            WM_DISPLAYCHANGE, WM_NCDESTROY, WM_SETTINGCHANGE, WM_WTSSESSION_CHANGE,
        },
    },
};

// Out-of-context WinEvents are delivered on the installing GUI thread. One
// workbench exists per process. No event carries keystrokes or window content.
thread_local! {static ACTIVE: RefCell<Option<Hooks>>=const {RefCell::new(None)};}
struct Hooks {
    menu: Option<super::gestures::Hook>,
    drop_targets: Option<super::shortcut_drop_bridge::Targets>,
    board: HWND,
    system_icon_wheel: bool,
    foreground_hook: HWINEVENTHOOK,
    shell_hook: HWINEVENTHOOK,
    session_notices: bool,
    wake: Arc<Wake>,
}
impl Drop for Hooks {
    fn drop(&mut self) {
        unsafe {
            if !self.foreground_hook.is_invalid() {
                let _ = UnhookWinEvent(self.foreground_hook);
            }
            if !self.shell_hook.is_invalid() {
                let _ = UnhookWinEvent(self.shell_hook);
            }
            if self.session_notices {
                let _ = WTSUnRegisterSessionNotification(self.board);
            }
        }
    }
}
unsafe extern "system" fn foreground_event(
    hook: HWINEVENTHOOK,
    event: u32,
    window: HWND,
    object: i32,
    child: i32,
    _thread: u32,
    _time: u32,
) {
    ACTIVE.with(|cell| {
        let Ok(active) = cell.try_borrow() else {
            return;
        };
        let Some(state) = active.as_ref() else { return };
        if event == EVENT_SYSTEM_FOREGROUND && hook == state.foreground_hook {
            state.wake.notify.notify_one();
        } else if hook == state.shell_hook
            && (object == OBJID_WINDOW.0 || object == OBJID_CLIENT.0)
            && child == 0
        {
            let host = GetAncestor(state.board, GA_PARENT);
            if !host.is_invalid() && (window == host || GetAncestor(window, GA_PARENT) == host) {
                state.wake.notify.notify_one();
            }
        }
    });
}
unsafe extern "system" fn window_event(
    window: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _data: usize,
) -> LRESULT {
    match msg {
        WM_DISPLAYCHANGE | WM_SETTINGCHANGE | WM_WTSSESSION_CHANGE => ACTIVE.with(|cell| {
            if let Ok(active) = cell.try_borrow() {
                if let Some(state) = active.as_ref().filter(|s| s.board == window) {
                    if msg == WM_DISPLAYCHANGE || (msg == WM_SETTINGCHANGE && w.0 == 0x14) {
                        // SPI_SETDESKWALLPAPER
                        state.wake.wallpaper.store(true, Ordering::Release);
                    }
                    state.wake.system_change();
                }
            }
        }),
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(window, Some(window_event), id);
            // Release hooks outside the borrow in case Windows re-enters the window.
            let old = ACTIVE.with(|cell| cell.borrow_mut().take_if(|s| s.board == window));
            drop(old);
        }
        _ => {}
    }
    DefSubclassProc(window, msg, w, l)
}

pub(super) fn set_input_modes(
    board: HWND,
    open: bool,
    wheel: bool,
    icon_wheel: bool,
    native_icon_drag: bool,
    private_page: bool,
    launch_grids: Vec<[i32; 4]>,
) {
    ACTIVE.with_borrow_mut(|active| {
        if let Some(hooks) = active.as_mut().filter(|s| s.board == board) {
            hooks.system_icon_wheel = icon_wheel && !private_page && !open;
            if let Some(menu) = &hooks.menu {
                menu.set_modes(open, wheel, icon_wheel, native_icon_drag);
            }
            if let Some(targets) = &mut hooks.drop_targets {
                targets.update(native_icon_drag, private_page, launch_grids);
            }
        }
    });
}

pub(super) fn system_icon_wheel_enabled(board: HWND) -> bool {
    ACTIVE.with_borrow(|active| {
        active
            .as_ref()
            .is_some_and(|hooks| hooks.board == board && hooks.system_icon_wheel)
    })
}

#[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
pub(super) fn fixture_drop_target(
    board: HWND,
    hit: HWND,
) -> Option<windows::Win32::System::Ole::IDropTarget> {
    ACTIVE.with_borrow(|s| {
        s.as_ref()
            .filter(|hooks| hooks.board == board)?
            .drop_targets
            .as_ref()?
            .fixture_target(hit)
    })
}

pub(super) fn subscribe(window: &tauri::WebviewWindow, wake: Arc<Wake>) -> Arc<AtomicBool> {
    let ready = Arc::new(AtomicBool::new(false));
    let subscribed = ready.clone();
    let board = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(hwnd) = board.hwnd() else {
            return;
        };
        unsafe {
            if !SetWindowSubclass(hwnd, Some(window_event), 1, 0).as_bool() {
                return;
            }
            let mut shell_pid = 0;
            GetWindowThreadProcessId(GetAncestor(hwnd, GA_PARENT), Some(&mut shell_pid));
            let shell_hook = if shell_pid == 0 {
                HWINEVENTHOOK::default()
            } else {
                // Only Explorer desktop show/hide/reorder can change the child's stacking.
                SetWinEventHook(
                    EVENT_OBJECT_SHOW,
                    EVENT_OBJECT_REORDER,
                    None,
                    Some(foreground_event),
                    shell_pid,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };
            let hooks = Hooks {
                system_icon_wheel: false,
                drop_targets: super::shortcut_drop_bridge::Targets::install(&board, hwnd)
                    .inspect_err(
                        |error| tracing::warn!(%error,"desktop shortcut drops unavailable"),
                    )
                    .ok(),
                menu: super::gestures::Hook::install(&board, hwnd)
                    .inspect_err(|error| tracing::warn!(%error, "desktop context menu unavailable"))
                    .ok(),
                board: hwnd,
                foreground_hook: SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    None,
                    Some(foreground_event),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                ),
                shell_hook,
                session_notices: WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)
                    .is_ok(),
                wake: wake.clone(),
            };
            let complete = !hooks.foreground_hook.is_invalid()
                && !hooks.shell_hook.is_invalid()
                && hooks.session_notices;
            ACTIVE.with(|cell| cell.replace(Some(hooks)));
            subscribed.store(complete, Ordering::Release);
            wake.system_change();
        }
    });
    ready
}
