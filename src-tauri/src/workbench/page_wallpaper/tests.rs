use super::*;
#[path = "../tests/private_desktop.rs"]
mod private_desktop;
use std::{cell::Cell, rc::Rc};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindow, GetWindowLongW, SendMessageW, GWL_STYLE, GW_HWNDNEXT, WS_OVERLAPPED,
};

unsafe fn fixture_window(parent: Option<HWND>, x: i32, y: i32) -> HWND {
    CreateWindowExW(
        Default::default(),
        w!("STATIC"),
        PCWSTR::null(),
        if parent.is_some() {
            WS_CHILD | WS_VISIBLE
        } else {
            WS_OVERLAPPED
        },
        x,
        y,
        440,
        300,
        parent,
        None,
        None,
        None,
    )
    .unwrap()
}

#[test]
fn wallpaper_middle_click_toggles_once_and_rejects_drags_or_chords() {
    use windows::Win32::System::StationsAndDesktops::{SetThreadDesktop, HDESK};
    let Some(desktop) = private_desktop::fixture("YiLianMiddleClick") else {
        return;
    };
    let handle = desktop.0 as usize;
    std::thread::spawn(move || unsafe {
        SetThreadDesktop(HDESK(handle as _)).unwrap();
        let host = fixture_window(None, 0, 0);
        let board = fixture_window(Some(host), 0, 0);
        let received = Rc::new(RefCell::new(Vec::new()));
        let captured = received.clone();
        configure(board, true, move |input| captured.borrow_mut().push(input)).unwrap();
        let layer = installed(board).unwrap();
        let send = |message, flags, x: isize| {
            SendMessageW(
                layer,
                message,
                Some(WPARAM(flags)),
                Some(LPARAM((30 << 16) | x)),
            );
        };
        let down = MK_MBUTTON.0 as usize;
        send(WM_MBUTTONUP, 0, 24);
        send(WM_MBUTTONDOWN, down, 24);
        assert!(received.borrow().is_empty());
        send(WM_MBUTTONUP, 0, 24);
        send(WM_MBUTTONUP, 0, 24);
        assert_eq!(received.borrow().as_slice(), &[PageInput::Toggle]);
        send(WM_MBUTTONDOWN, down, 24);
        send(WM_MBUTTONUP, 0, 360);
        send(WM_MBUTTONDOWN, down, 24);
        send(WM_MOUSEMOVE, down, 360);
        send(WM_MOUSEMOVE, down, 24);
        send(WM_MBUTTONUP, 0, 24);
        send(WM_MBUTTONDOWN, down | 4, 24);
        send(WM_MBUTTONUP, 0, 24);
        send(WM_MBUTTONDOWN, down, 24);
        send(WM_MBUTTONUP, 8, 24);
        for message in [WM_RBUTTONDOWN, WM_CANCELMODE, WM_CAPTURECHANGED] {
            send(WM_MBUTTONDOWN, down, 24);
            send(message, 0, 24);
            send(WM_MBUTTONUP, 0, 24);
        }
        send(WM_MBUTTONDOWN, down, 24);
        let captured = received.clone();
        configure(board, true, move |input| captured.borrow_mut().push(input)).unwrap();
        send(WM_MBUTTONUP, 0, 24);
        assert_eq!(received.borrow().as_slice(), &[PageInput::Toggle]);
        send(WM_MBUTTONDOWN, down, 24);
        send(WM_MBUTTONUP, 0, 24);
        assert_eq!(
            received.borrow().as_slice(),
            &[PageInput::Toggle, PageInput::Toggle]
        );
        DestroyWindow(host).unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn separate_pages_cover_the_icon_layer_in_place_and_release_it_on_close() {
    unsafe {
        // The top-level fixture stays hidden. It owns both the simulated icon view and board.
        let host = fixture_window(None, 80, 20);
        let icons = fixture_window(Some(host), 0, 0);
        let board = fixture_window(Some(host), 16, 10);
        SetWindowPos(
            board,
            Some(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .unwrap();
        let style = GetWindowLongW(icons, GWL_STYLE);
        let menu = Rc::new(Cell::new(None));
        let captured = menu.clone();
        configure(board, false, |_| {}).unwrap();
        assert!(installed(board).is_none());
        configure(board, true, move |input| captured.set(Some(input))).unwrap();
        let layer = installed(board).unwrap();
        assert_eq!(GetWindow(board, GW_HWNDNEXT).unwrap(), layer);
        assert_eq!(GetWindow(layer, GW_HWNDNEXT).unwrap(), icons);
        let mut actual = RECT::default();
        let mut expected = RECT::default();
        GetWindowRect(layer, &mut actual).unwrap();
        GetWindowRect(board, &mut expected).unwrap();
        assert_eq!(actual, expected);
        let point = ((actual.top + 36) << 16) | ((actual.left + 24) & 0xffff);
        SendMessageW(layer, WM_CONTEXTMENU, None, Some(LPARAM(point as isize)));
        assert_eq!(menu.get(), Some(PageInput::Menu(24, 36)));
        SendMessageW(layer, WM_LBUTTONDOWN, None, None);
        assert_eq!(menu.get(), Some(PageInput::Focus));
        SendMessageW(layer, WM_RBUTTONUP, None, Some(LPARAM((55 << 16) | 14)));
        assert_eq!(menu.get(), Some(PageInput::Menu(14, 55)));
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM(120 << 16)), None);
        assert_eq!(
            menu.get(),
            Some(PageInput::Menu(14, 55)),
            "ordinary scrolling preserves the page"
        );
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM((120 << 16) | 8)), None);
        assert_eq!(menu.get(), Some(PageInput::Wheel(120)));
        SendMessageW(
            layer,
            WM_MOUSEWHEEL,
            Some(WPARAM(((-60i16 as u16 as usize) << 16) | 8)),
            None,
        );
        assert_eq!(menu.get(), Some(PageInput::Wheel(-60)));
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM((120 << 16) | 4)), None);
        assert_eq!(menu.get(), Some(PageInput::IconWheel(120)));
        SendMessageW(
            layer,
            WM_MOUSEWHEEL,
            Some(WPARAM(((-120i16 as u16 as usize) << 16) | 4)),
            None,
        );
        assert_eq!(menu.get(), Some(PageInput::IconWheel(-120)));
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM((120 << 16) | 12)), None);
        assert_eq!(menu.get(), Some(PageInput::IconWheel(-120)));
        configure(board, true, |_| {}).unwrap();
        assert_eq!(installed(board), Some(layer));
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM((120 << 16) | 4)), None);
        assert_eq!(menu.get(), Some(PageInput::IconWheel(-120)));
        let captured = menu.clone();
        configure(board, true, move |input| captured.set(Some(input))).unwrap();
        assert_eq!(installed(board), Some(layer));
        SendMessageW(layer, WM_MOUSEWHEEL, Some(WPARAM((120 << 16) | 4)), None);
        assert_eq!(menu.get(), Some(PageInput::IconWheel(120)));
        SetWindowPos(
            board,
            None,
            0,
            0,
            0,
            0,
            SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
        .unwrap();
        assert_eq!(GetWindowLongW(layer, GWL_STYLE) as u32 & WS_VISIBLE.0, 0);
        SetWindowPos(
            board,
            None,
            0,
            0,
            0,
            0,
            SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
        .unwrap();
        assert_ne!(GetWindowLongW(layer, GWL_STYLE) as u32 & WS_VISIBLE.0, 0);
        SetWindowPos(board, None, 30, 25, 360, 220, SWP_NOZORDER | SWP_NOACTIVATE).unwrap();
        refresh(board).unwrap();
        GetWindowRect(layer, &mut actual).unwrap();
        GetWindowRect(board, &mut expected).unwrap();
        assert_eq!(actual, expected);
        configure(board, false, |_| {}).unwrap();
        assert!(installed(board).is_none());
        assert!(!IsWindow(Some(layer)).as_bool());
        assert_eq!(GetWindowLongW(icons, GWL_STYLE), style);

        configure(board, true, |_| {}).unwrap();
        let second = installed(board).unwrap();
        DestroyWindow(board).unwrap();
        assert!(!IsWindow(Some(second)).as_bool());
        assert_eq!(GetWindowLongW(icons, GWL_STYLE), style);
        DestroyWindow(host).unwrap();
    }
}
