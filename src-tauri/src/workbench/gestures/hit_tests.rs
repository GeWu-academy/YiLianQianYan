#[path = "../tests/private_desktop.rs"]
mod private_desktop;
use super::super::input::{Handler, Work};
use super::{target, wallpaper_target, ListHitTest, Target};
use crate::workbench::page_wallpaper;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};
use windows::{
    core::{w, PCWSTR, PWSTR},
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{ClientToScreen, CreateRectRgn, SetWindowRgn, UpdateWindow},
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            LibraryLoader::GetModuleHandleW,
            StationsAndDesktops::{SetThreadDesktop, HDESK},
        },
        UI::{
            Controls::{
                InitCommonControlsEx, ICC_LISTVIEW_CLASSES, INITCOMMONCONTROLSEX, LVIF_TEXT,
                LVIR_LABEL, LVITEMW, LVM_ARRANGE, LVM_GETITEMRECT, LVM_INSERTITEMW,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
                RegisterClassW, SendMessageW, SetWindowPos, UnregisterClassW, HWND_TOP, MSG,
                PM_REMOVE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WNDCLASSW, WS_CHILD,
                WS_EX_NOACTIVATE, WS_POPUP, WS_VISIBLE,
            },
        },
    },
};

unsafe extern "system" fn view_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, w, l)
}

unsafe fn child_window(
    parent: HWND,
    class: PCWSTR,
    [x, y, width, height]: [i32; 4],
    instance: HINSTANCE,
) -> HWND {
    CreateWindowExW(
        WS_EX_NOACTIVATE,
        class,
        PCWSTR::null(),
        WS_CHILD | WS_VISIBLE,
        x,
        y,
        width,
        height,
        Some(parent),
        None,
        Some(instance),
        None,
    )
    .unwrap()
}

#[test]
fn private_desktop_icon_and_blank_have_distinct_hits() {
    let Some(desktop) = private_desktop::fixture("YiLianMenuHit") else {
        return;
    };
    let handle = desktop.0 as usize;
    let result = std::thread::spawn(move || unsafe {
        SetThreadDesktop(HDESK(handle as _)).unwrap();
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        InitCommonControlsEx(&INITCOMMONCONTROLSEX {
            dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_LISTVIEW_CLASSES,
        })
        .ok()
        .unwrap();
        let host = CreateWindowExW(
            WS_EX_NOACTIVATE,
            w!("STATIC"),
            w!("Desktop context menu fixture"),
            WS_POPUP | WS_VISIBLE,
            40,
            60,
            600,
            450,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let instance = HINSTANCE(GetModuleHandleW(None).unwrap().0);
        let view_class = w!("SHELLDLL_DefView");
        assert_ne!(
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(view_proc),
                hInstance: instance,
                lpszClassName: view_class,
                ..Default::default()
            }),
            0
        );
        let view = child_window(host, view_class, [0, 0, 600, 450], instance);
        let list = child_window(view, w!("SysListView32"), [20, 30, 520, 380], instance);
        let board = child_window(host, w!("BUTTON"), [0, 0, 600, 450], instance);
        let card = CreateRectRgn(225, 210, 270, 245);
        assert_ne!(SetWindowRgn(board, Some(card), true), 0);
        SetWindowPos(
            board,
            Some(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        )
        .unwrap();
        let mut title: Vec<u16> = "Fixture icon".encode_utf16().chain(Some(0)).collect();
        let item = LVITEMW {
            mask: LVIF_TEXT,
            pszText: PWSTR(title.as_mut_ptr()),
            ..Default::default()
        };
        assert_eq!(
            SendMessageW(
                list,
                LVM_INSERTITEMW,
                None,
                Some(LPARAM(&item as *const _ as isize))
            )
            .0,
            0
        );
        SendMessageW(list, LVM_ARRANGE, None, None);
        let _ = UpdateWindow(list);
        let mut bounds = RECT {
            left: LVIR_LABEL as i32,
            ..Default::default()
        };
        assert_ne!(
            SendMessageW(
                list,
                LVM_GETITEMRECT,
                None,
                Some(LPARAM(&mut bounds as *mut _ as isize))
            )
            .0,
            0
        );
        let screen = |x, y| {
            let mut point = POINT { x, y };
            ClientToScreen(list, &mut point).ok().unwrap();
            point
        };
        let mut inspector = ListHitTest::default();
        assert!(
            matches!(target(board, screen(450, 330)), Some(Target::IconList(hwnd)) if hwnd == list),
            "blank point routes through Explorer's icon view"
        );
        assert!(
            matches!(target(board, screen(560, 400)), Some(Target::Background)),
            "exposed view background"
        );
        assert!(
            target(board, screen(220, 200)).is_none(),
            "widget owns its card"
        );
        assert!(
            target(board, screen(620, 500)).is_none(),
            "outside workbench monitor"
        );
        assert!(
            inspector.blank(list, screen(450, 330)),
            "empty list surface"
        );
        assert!(
            !inspector.blank(
                list,
                screen(
                    (bounds.left + bounds.right) / 2,
                    (bounds.top + bounds.bottom) / 2
                )
            ),
            "icon label"
        );
        assert!(!inspector.blank(list, screen(560, 400)), "outside list");
        let overlay_at = screen(145, 130);
        let overlay = CreateWindowExW(
            WS_EX_NOACTIVATE,
            w!("BUTTON"),
            PCWSTR::null(),
            WS_POPUP | WS_VISIBLE,
            overlay_at.x,
            overlay_at.y,
            60,
            40,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert!(
            target(board, screen(150, 135)).is_none(),
            "overlapping application window"
        );
        let blank = screen(450, 330);
        let icon = screen(
            (bounds.left + bounds.right) / 2,
            (bounds.top + bounds.bottom) / 2,
        );
        let (clicks, events) = mpsc::channel();
        let menu_open = Arc::new(AtomicBool::new(false));
        let mut popup = Handler {
            drag_source: super::super::input::DragSource::new(Arc::new(AtomicBool::new(true))),
            board,
            work: clicks,
            pressed: None,
            middle: Default::default(),
            menu_open: menu_open.clone(),
            wheel_enabled: Arc::new(AtomicBool::new(true)),
            icon_wheel_enabled: Arc::new(AtomicBool::new(true)),
        };
        let exposed = screen(560, 400);
        assert_ne!(
            SetWindowRgn(board, Some(CreateRectRgn(0, 0, 0, 0)), true),
            0
        );
        assert!(target(board, exposed).is_none());
        super::set_empty_ready(board, true);
        assert!(popup.press(exposed, false));
        assert!(popup.release(exposed));
        assert!(matches!(events.try_recv(), Ok(Work::Open(_))));
        popup.middle_button(blank, true, true);
        popup.middle_button(blank, false, true);
        assert!(matches!(events.try_recv(), Ok(Work::MiddleClick { .. })));
        assert!(inspector.blank_click(board, blank, blank));
        assert!(!inspector.blank_click(board, icon, icon));
        super::set_empty_ready(board, false);
        assert!(target(board, blank).is_none());
        assert_ne!(
            SetWindowRgn(board, Some(CreateRectRgn(225, 210, 270, 245)), true),
            0
        );
        popup.drag_source.press(board, icon);
        popup.drag_source.moved(icon, &popup.work);
        assert!(
            events.try_recv().is_err(),
            "a normal desktop click never reveals a drop band"
        );
        popup.drag_source.moved(blank, &popup.work);
        match events.try_recv() {
            Ok(Work::DragStart { list: hwnd, origin }) => {
                assert_eq!(hwnd, list.0 as usize);
                assert_eq!(inspector.hit_icon(list, origin), Some(true));
                assert_eq!(inspector.hit_icon(list, blank), Some(false));
            }
            _ => panic!("an actual desktop item starts the edge gesture"),
        }
        popup.middle_button(blank, true, true);
        popup.middle_button(blank, false, true);
        assert!(events.try_recv().is_err(), "dragging an icon never toggles");
        popup.drag_source.release(&popup.work);
        assert!(matches!(events.try_recv(), Ok(Work::DragEnd)));
        let board_at = screen(220, 200);
        let background = screen(560, 400);
        for point in [overlay_at, board_at, screen(620, 500)] {
            popup.middle_button(point, true, true);
            popup.middle_button(point, false, true);
            assert!(
                events.try_recv().is_err(),
                "application or WebView owns the click"
            );
        }
        for (at, expected) in [(blank, true), (background, true), (icon, false)] {
            popup.middle_button(at, true, true);
            assert!(events.try_recv().is_err(), "wait for release");
            popup.middle_button(at, false, true);
            let Ok(Work::MiddleClick { origin, point }) = events.try_recv() else {
                panic!("a paired middle click must be inspected on the worker");
            };
            assert_eq!(inspector.blank_click(board, origin, point), expected);
            popup.middle_button(at, false, true);
            assert!(events.try_recv().is_err(), "one toggle at most");
        }
        assert!(!inspector.blank_click(board, icon, blank));
        assert!(!inspector.blank_click(board, blank, icon));
        popup.middle_button(blank, true, true);
        popup.middle.moved(overlay_at);
        popup.middle_button(blank, false, true);
        popup.middle_button(blank, true, true);
        popup.middle_button(icon, false, true);
        popup.middle_button(blank, true, false);
        popup.middle_button(blank, false, true);
        popup.middle_button(blank, true, true);
        popup.middle_button(blank, false, false);
        popup.pressed = Some(blank);
        popup.middle_button(blank, true, true);
        popup.pressed = None;
        popup.middle_button(blank, false, true);
        assert!(events.try_recv().is_err(), "drag or chord never toggles");
        page_wallpaper::configure(board, true, |_| {}).unwrap();
        assert!(wallpaper_target(board, blank));
        assert!(!wallpaper_target(board, board_at));
        popup.middle_button(blank, true, true);
        popup.middle_button(blank, false, true);
        assert!(
            events.try_recv().is_err(),
            "the wallpaper handles its own middle click exactly once"
        );
        page_wallpaper::configure(board, false, |_| {}).unwrap();
        assert!(popup.wheel(icon, 120, false));
        assert!(matches!(events.try_recv(), Ok(Work::Wheel(120))));
        assert!(popup.wheel(blank, -60, false));
        assert!(matches!(events.try_recv(), Ok(Work::Wheel(-60))));
        assert!(
            !popup.wheel(screen(220, 200), 120, false),
            "WebView handles its own wheel"
        );
        assert!(
            !popup.wheel(overlay_at, 120, false),
            "another application keeps its wheel"
        );
        assert!(popup.wheel(icon, 120, true));
        assert!(matches!(events.try_recv(), Ok(Work::IconWheel(120))));
        assert!(popup.wheel(blank, -120, true));
        assert!(matches!(events.try_recv(), Ok(Work::IconWheel(-120))));
        assert!(!popup.wheel(screen(220, 200), 120, true));
        assert!(!popup.wheel(overlay_at, 120, true));
        popup.icon_wheel_enabled.store(false, Ordering::Relaxed);
        assert!(!popup.wheel(icon, 120, true));
        popup.icon_wheel_enabled.store(true, Ordering::Relaxed);
        popup.dismiss_if_outside(icon);
        assert!(
            events.try_recv().is_err(),
            "regular clicks do not notify a closed popup"
        );
        menu_open.store(true, Ordering::Relaxed);
        popup.middle_button(blank, true, true);
        popup.middle_button(blank, false, true);
        assert!(events.try_recv().is_err(), "an open popup blocks toggle");
        assert!(
            !popup.wheel(blank, 120, false),
            "an open popup owns its input"
        );
        assert!(
            !popup.wheel(blank, 120, true),
            "an open popup keeps Shift+wheel too"
        );
        popup.dismiss_if_outside(screen(220, 200));
        assert!(
            events.try_recv().is_err(),
            "input inside the board goes to the WebView"
        );
        for outside in [icon, blank, overlay_at] {
            popup.dismiss_if_outside(outside);
            assert!(
                matches!(events.try_recv(), Ok(Work::Dismiss)),
                "icon, desktop gap and another window dismiss the popup"
            );
        }
        let board_handle = board.0 as usize;
        let (work, requests) = mpsc::channel();
        let input_thread = std::thread::spawn(move || {
            SetThreadDesktop(HDESK(handle as _)).unwrap();
            let mut input = Handler {
                drag_source: Default::default(),
                board: HWND(board_handle as _),
                work,
                pressed: None,
                middle: Default::default(),
                menu_open: Arc::new(AtomicBool::new(false)),
                wheel_enabled: Arc::new(AtomicBool::new(false)),
                icon_wheel_enabled: Arc::new(AtomicBool::new(false)),
            };
            assert!(!input.release(blank), "unpaired release");
            assert!(!input.press(icon, false), "Explorer owns the icon click");
            assert!(!input.release(icon));
            assert!(
                !input.press(blank, true),
                "Shift preserves the Windows menu"
            );
            assert!(!input.release(blank));
            assert!(input.press(blank, false), "claim desktop background press");
            assert!(input.release(blank), "claim matching release and emit once");
            assert!(!input.release(blank));
            assert!(input.press(blank, false));
            assert!(input.release(icon), "end right drag without opening menu");
        });
        let mut opened = Vec::new();
        loop {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
            match requests.recv_timeout(Duration::from_millis(1)) {
                Ok(Work::Inspect { list, point, reply }) => {
                    let _ = reply.send(inspector.blank(HWND(list as _), point));
                }
                Ok(Work::Open(point)) => opened.push([point.x, point.y]),
                Ok(Work::MiddleClick { .. }) => panic!("only right-button messages"),
                Ok(Work::Dismiss) => panic!("no popup open during right-drag checks"),
                Ok(Work::Wheel(_) | Work::IconWheel(_)) => {
                    panic!("only right-button messages during paired click test")
                }
                Ok(Work::DragStart { .. } | Work::DragEnd) => {
                    panic!("only right-button messages during paired click test")
                }
                Err(mpsc::RecvTimeoutError::Timeout) => (),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        input_thread.join().unwrap();
        assert_eq!(opened, [[470, 360]], "one physical board-client coordinate");
        drop(inspector);
        DestroyWindow(overlay).unwrap();
        DestroyWindow(host).unwrap();
        UnregisterClassW(view_class, Some(instance)).unwrap();
        CoUninitialize();
    })
    .join();
    result.unwrap();
}
