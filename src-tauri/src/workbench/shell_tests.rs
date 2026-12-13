use super::*;
use std::cell::Cell;
use windows::Win32::{
    Foundation::{LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WM_WINDOWPOSCHANGED, WS_CHILD, WS_POPUP,
        },
    },
};

unsafe extern "system" fn count_updates(
    window: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    if message == WM_WINDOWPOSCHANGED {
        let count = &*(data as *const Cell<usize>);
        count.set(count.get() + 1);
    }
    DefSubclassProc(window, message, w, l)
}

#[test]
fn refreshing_identical_card_bounds_does_not_redraw_the_native_window() {
    unsafe {
        let host = CreateWindowExW(
            Default::default(),
            w!("STATIC"),
            PCWSTR::null(),
            WS_POPUP,
            0,
            0,
            200,
            150,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let child = CreateWindowExW(
            Default::default(),
            w!("STATIC"),
            PCWSTR::null(),
            WS_CHILD,
            0,
            0,
            200,
            150,
            Some(host),
            None,
            None,
            None,
        )
        .unwrap();
        let updates = Cell::new(0usize);
        SetWindowSubclass(child, Some(count_updates), 1, &updates as *const _ as usize)
            .ok()
            .unwrap();
        let mut area = Region {
            x: 10.,
            y: 15.,
            width: 50.,
            height: 30.,
        };
        let publish = |region: &Region| {
            set_regions(child, std::slice::from_ref(region), [200., 150.]).unwrap()
        };
        publish(&area);
        let first = updates.get();
        for _ in 0..8 {
            publish(&area);
        }
        let unchanged = updates.get();
        area.x += 20.;
        publish(&area);
        let moved = updates.get();
        RemoveWindowSubclass(child, Some(count_updates), 1)
            .ok()
            .unwrap();
        DestroyWindow(host).unwrap();
        assert!(
            first > 0 && moved > unchanged,
            "the fixture observes real window-region changes"
        );
        assert_eq!(unchanged, first);
    }
}
