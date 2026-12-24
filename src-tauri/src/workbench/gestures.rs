mod hit;
pub(super) use hit::set_empty_ready;
mod input;
use input::{DragSource, Handler, Work};

use serde::Serialize;
use std::{
    cell::{Cell, RefCell},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
};
use tauri::{Emitter, WebviewWindow};
use windows::Win32::{
    Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        LibraryLoader::GetModuleHandleW,
        Threading::GetCurrentThreadId,
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_CONTROL, VK_LBUTTON, VK_LWIN, VK_MBUTTON, VK_MENU, VK_RBUTTON,
            VK_RWIN, VK_SHIFT,
        },
        WindowsAndMessaging::{
            CallNextHookEx, DispatchMessageW, GetGUIThreadInfo, GetMessageW, GetSystemMetrics,
            IsWindowVisible, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
            UnhookWindowsHookEx, GUITHREADINFO, GUI_INMENUMODE, GUI_POPUPMENUMODE,
            GUI_SYSTEMMENUMODE, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE, SM_CXDRAG, SM_CYDRAG,
            WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEMOVE,
            WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP,
        },
    },
};

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Gesture {
    Menu { x: i32, y: i32 },
    Dismiss,
    Toggle,
    Wheel { delta: i16 },
    IconWheel { delta: i16 },
    NativeDrag { active: bool },
}

// Remember a drag even if the pointer returns to its starting point before release.
#[derive(Default)]
pub(super) struct MiddleClick(Cell<Option<POINT>>);

impl MiddleClick {
    pub(super) fn start(&self, point: POINT) {
        self.0.set(Some(point));
    }

    pub(super) fn cancel(&self) {
        self.0.set(None);
    }

    pub(super) unsafe fn moved(&self, point: POINT) {
        if let Some(origin) = self.0.get() {
            if origin.x.abs_diff(point.x) >= GetSystemMetrics(SM_CXDRAG) as u32
                || origin.y.abs_diff(point.y) >= GetSystemMetrics(SM_CYDRAG) as u32
            {
                self.cancel();
            }
        }
    }

    pub(super) unsafe fn finish(&self, point: POINT) -> Option<POINT> {
        self.moved(point);
        self.0.take()
    }
}

pub(super) fn toggle(window: &WebviewWindow) {
    let _ = window.emit_to(super::LABEL, "desktop-workbench:gesture", Gesture::Toggle);
}

pub(super) fn send_wheel(window: &WebviewWindow, delta: i16, icons: bool) {
    let _ = window.emit_to(
        super::LABEL,
        "desktop-workbench:gesture",
        if icons {
            Gesture::IconWheel { delta }
        } else {
            Gesture::Wheel { delta }
        },
    );
}

pub(super) fn open_menu(window: &WebviewWindow, point: POINT) {
    // An explicit desktop click opens a keyboard-operable menu inside WebView2.
    let _ = window.set_focus();
    let _ = window.as_ref().set_focus();
    let _ = window.emit_to(
        super::LABEL,
        "desktop-workbench:gesture",
        Gesture::Menu {
            x: point.x,
            y: point.y,
        },
    );
}

thread_local! { static HANDLER: RefCell<Option<Handler>> = const { RefCell::new(None) }; }

/// Only the board's lifetime owns this listener. A separate message pump keeps
/// unrelated mouse input independent of the WebView's UI thread.
pub(super) struct Hook {
    thread: u32,
    open: Arc<AtomicBool>,
    wheel: Arc<AtomicBool>,
    icon_wheel: Arc<AtomicBool>,
    drag: Arc<AtomicBool>,
}

impl Hook {
    pub(super) fn set_modes(&self, open: bool, wheel: bool, icon_wheel: bool, drag: bool) {
        self.open.store(open, Ordering::Relaxed);
        self.wheel.store(wheel, Ordering::Relaxed);
        self.icon_wheel.store(icon_wheel, Ordering::Relaxed);
        self.drag.store(drag, Ordering::Relaxed);
    }

    pub(super) fn install(window: &WebviewWindow, board: HWND) -> Result<Self, String> {
        let (work, requests) = mpsc::channel();
        let window = window.clone();
        let board = board.0 as usize;
        thread::Builder::new()
            .name("desktop-menu-actions".into())
            .spawn(move || unsafe {
                let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let mut inspector = hit::ListHitTest::default();
                let mut drag_notified = false;
                for request in requests {
                    match request {
                        Work::Inspect { list, point, reply } => {
                            let _ = reply.send(com && inspector.blank(HWND(list as _), point));
                        }
                        Work::Open(point) if IsWindowVisible(HWND(board as _)).as_bool() => {
                            open_menu(&window, point);
                        }
                        Work::Open(_) => (),
                        Work::MiddleClick { origin, point } => {
                            if com && inspector.blank_click(HWND(board as _), origin, point) {
                                toggle(&window);
                            }
                        }
                        Work::Wheel(delta) => send_wheel(&window, delta, false),
                        Work::IconWheel(delta) => send_wheel(&window, delta, true),
                        Work::DragStart { list, origin } => {
                            drag_notified =
                                com && inspector.hit_icon(HWND(list as _), origin) == Some(true);
                            if drag_notified {
                                let _ = window.emit_to(
                                    super::LABEL,
                                    "desktop-workbench:gesture",
                                    Gesture::NativeDrag { active: true },
                                );
                            }
                        }
                        Work::DragEnd => {
                            if std::mem::take(&mut drag_notified) {
                                let _ = window.emit_to(
                                    super::LABEL,
                                    "desktop-workbench:gesture",
                                    Gesture::NativeDrag { active: false },
                                );
                            }
                        }
                        Work::Dismiss => {
                            let _ = window.emit_to(
                                super::LABEL,
                                "desktop-workbench:gesture",
                                Gesture::Dismiss,
                            );
                        }
                    }
                }
                drop(inspector);
                if com {
                    CoUninitialize();
                }
            })
            .map_err(super::strerr)?;

        let (ready, installed) = mpsc::sync_channel(1);
        let open = Arc::new(AtomicBool::new(false));
        let menu_open = open.clone();
        let wheel = Arc::new(AtomicBool::new(false));
        let wheel_enabled = wheel.clone();
        let icon_wheel = Arc::new(AtomicBool::new(false));
        let icon_wheel_enabled = icon_wheel.clone();
        let drag = Arc::new(AtomicBool::new(false));
        let drag_enabled = drag.clone();
        thread::Builder::new()
            .name("desktop-menu-input".into())
            .spawn(move || unsafe {
                let mut msg = MSG::default();
                // Create the thread's queue before publishing its ID to the owner.
                let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
                let hook = GetModuleHandleW(None).and_then(|module| {
                    SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), Some(HINSTANCE(module.0)), 0)
                });
                let hook = match hook {
                    Ok(hook) => hook,
                    Err(error) => {
                        let _ = ready.send(Err(error.to_string()));
                        return;
                    }
                };
                HANDLER.with(|cell| {
                    cell.replace(Some(Handler {
                        board: HWND(board as _),
                        work,
                        pressed: None,
                        middle: MiddleClick::default(),
                        menu_open,
                        wheel_enabled,
                        icon_wheel_enabled,
                        drag_source: DragSource::new(drag_enabled),
                    }))
                });
                if ready.send(Ok(GetCurrentThreadId())).is_ok() {
                    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                        DispatchMessageW(&msg);
                    }
                }
                let _ = UnhookWindowsHookEx(hook);
                HANDLER.with(|cell| cell.replace(None));
            })
            .map_err(super::strerr)?;
        installed.recv().map_err(super::strerr)?.map(|thread| Self {
            thread,
            open,
            wheel,
            icon_wheel,
            drag,
        })
    }
}

impl Drop for Hook {
    fn drop(&mut self) {
        let _ = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
    }
}

unsafe fn native_menu_active() -> bool {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    GetGUIThreadInfo(0, &mut info).is_ok()
        && info.flags.0 & (GUI_INMENUMODE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE).0 != 0
}

unsafe extern "system" fn mouse(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    let msg = message.0 as u32;
    if code == 0
        && matches!(
            msg,
            WM_RBUTTONDOWN
                | WM_RBUTTONUP
                | WM_LBUTTONDOWN
                | WM_LBUTTONUP
                | WM_MOUSEMOVE
                | WM_MBUTTONDOWN
                | WM_MBUTTONUP
                | WM_MOUSEWHEEL
        )
    {
        let input = &*(data.0 as *const MSLLHOOKSTRUCT);
        let point = input.pt;
        let claimed = HANDLER.with(|cell| {
            let Ok(mut slot) = cell.try_borrow_mut() else {
                return false;
            };
            let Some(handler) = slot.as_mut() else {
                return false;
            };
            if matches!(msg, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MOUSEWHEEL) {
                handler.middle.cancel();
            }
            match msg {
                WM_LBUTTONDOWN => {
                    handler.dismiss_if_outside(point);
                    handler.drag_source.release(&handler.work);
                    if !handler.menu_open.load(Ordering::Relaxed) {
                        handler.drag_source.press(handler.board, point);
                    }
                    false
                }
                WM_MOUSEMOVE => {
                    handler.middle.moved(point);
                    handler.drag_source.moved(point, &handler.work);
                    false
                }
                WM_MBUTTONDOWN if handler.menu_open.load(Ordering::Relaxed) => {
                    // A dismiss can reach the WebView before the wallpaper receives this
                    // press. Do not start a second action on our own wallpaper in that case.
                    handler.middle.cancel();
                    let on_wallpaper = hit::wallpaper_target(handler.board, point);
                    handler.dismiss_if_outside(point);
                    on_wallpaper
                }
                WM_MBUTTONDOWN | WM_MBUTTONUP => {
                    // Observe only. Explorer owns its icons, the WebView delivers auxclick,
                    // and an independent page handles its own wallpaper messages.
                    let plain = [
                        VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON,
                    ]
                    .iter()
                    .all(|key| GetAsyncKeyState(key.0.into()) >= 0);
                    handler.middle_button(
                        point,
                        msg == WM_MBUTTONDOWN,
                        plain && !native_menu_active(),
                    );
                    false
                }
                WM_LBUTTONUP => {
                    handler.drag_source.release(&handler.work);
                    false
                }
                WM_MOUSEWHEEL => {
                    let control = GetAsyncKeyState(VK_CONTROL.0.into()) < 0;
                    let shift = GetAsyncKeyState(VK_SHIFT.0.into()) < 0;
                    control != shift
                        && [
                            VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
                        ]
                        .iter()
                        .all(|key| GetAsyncKeyState(key.0.into()) >= 0)
                        && !native_menu_active()
                        && handler.wheel(point, (input.mouseData >> 16) as i16, shift)
                }
                WM_RBUTTONUP => handler.release(point),
                WM_RBUTTONDOWN if handler.press(point, GetAsyncKeyState(VK_SHIFT.0.into()) < 0) => {
                    true
                }
                _ => {
                    handler.dismiss_if_outside(point);
                    false
                }
            }
        });
        if claimed {
            return LRESULT(1);
        }
    }
    CallNextHookEx(None, code, message, data)
}
