#[path = "../../tests/private_desktop.rs"]
mod private_desktop;
use super::*;
use std::time::{Duration, Instant};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::{POINT, RECT},
        System::{
            Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
            Ole::{OleInitialize, OleUninitialize},
            StationsAndDesktops::{SetThreadDesktop, HDESK},
        },
        UI::Shell::{
            ExplorerBrowser, IExplorerBrowser, IFolderView2, IShellItem,
            SHCreateItemFromParsingName, EBO_NOPERSISTVIEWSTATE, EBO_NOTRAVELLOG, FVM_DETAILS,
            FVM_ICON, SBSP_ABSOLUTE,
        },
    },
};

thread_local! {
    static POPUP_PROBE: std::cell::Cell<(HMENU, Option<RECT>, bool)> =
        std::cell::Cell::new((HMENU::default(), None, false));
}

// This timer is dispatched by TrackPopupMenuEx on the fixture STA itself.
// EndMenu dismisses just the private popup without synthesizing global input.
unsafe extern "system" fn inspect_popup(_: HWND, _: u32, timer: usize, _: u32) {
    let _ = KillTimer(None, timer);
    POPUP_PROBE.with(|probe| {
        let (handle, _, _) = probe.get();
        let mut item = RECT::default();
        let rect = GetMenuItemRect(None, handle, 0, &mut item)
            .ok()
            .map(|_| item);
        let cancelled = EndMenu().is_ok();
        probe.set((handle, rect, cancelled));
    });
}

#[test]
fn native_menu_metadata_preserves_state_and_submenus() {
    assert_eq!(title("查看(&V)"), "查看");
    unsafe {
        let root = Menu(CreatePopupMenu().unwrap());
        let child = CreatePopupMenu().unwrap();
        AppendMenuW(root.0, MF_POPUP, child.0 as usize, w!("&View")).unwrap();
        AppendMenuW(root.0, MF_GRAYED | MF_CHECKED, 53, w!("Grid && guides")).unwrap();
        let (info, label) = details(root.0, 0).unwrap();
        assert_eq!(info.hSubMenu, child);
        assert_eq!(label, "View");
        let (info, label) = details(root.0, 1).unwrap();
        assert_eq!(label, "Grid & guides");
        assert!(info.fState.contains(MFS_CHECKED));
        assert_ne!(info.fState.0 & MFS_DISABLED.0, 0);
    }
}

fn pump() {
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    std::thread::sleep(Duration::from_millis(10));
}

#[test]
fn private_explorer_folder_background_uses_system_commands() {
    let Some(desktop) = private_desktop::fixture("YiLianShellMenu") else {
        return;
    };
    let name = format!("YiLianShellMenu-{}", std::process::id());
    let dir = std::env::temp_dir().join(&name);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.clone();
    let id = desktop.0 as usize;
    let result = std::thread::spawn(move || unsafe {
        SetThreadDesktop(HDESK(id as _)).unwrap();
        OleInitialize(None).unwrap();
        {
            let host = Owner(
                CreateWindowExW(
                    WS_EX_TOOLWINDOW,
                    w!("STATIC"),
                    PCWSTR::null(),
                    WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                    0,
                    0,
                    640,
                    400,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap(),
            );
            let browser: IExplorerBrowser =
                CoCreateInstance(&ExplorerBrowser, None, CLSCTX_INPROC_SERVER).unwrap();
            browser
                .SetOptions(EBO_NOPERSISTVIEWSTATE | EBO_NOTRAVELLOG)
                .unwrap();
            browser
                .Initialize(
                    host.0,
                    &RECT {
                        right: 640,
                        bottom: 400,
                        ..Default::default()
                    },
                    None,
                )
                .unwrap();
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None).unwrap();
            // The item popup must target the selected Shell object, not the desktop background.
            {
                use windows::Win32::{
                    System::Com::CoTaskMemFree, UI::Shell::SHGetIDListFromObject,
                };
                let pidl = SHGetIDListFromObject(&item).unwrap();
                let menu =
                    super::super::icon::item_menu(pidl, host.0, POINT { x: 40, y: 40 }).unwrap();
                assert!(menu
                    .items()
                    .unwrap()
                    .iter()
                    .any(|entry| entry.enabled && !entry.submenu));
                POPUP_PROBE.with(|probe| probe.set((menu.handle.0, None, false)));
                let timer = SetTimer(None, 0, 360, Some(inspect_popup));
                assert_ne!(timer, 0);
                menu.show_item().unwrap();
                POPUP_PROBE
                    .with(|probe| assert!(probe.get().2, "private item menu must be dismissible"));
                CoTaskMemFree(Some(pidl.cast()));
            }
            browser.BrowseToObject(&item, SBSP_ABSOLUTE).unwrap();
            let deadline = Instant::now() + Duration::from_secs(12);
            let view: IShellView = loop {
                pump();
                if let Ok(view) = browser.GetCurrentView() {
                    break view;
                }
                assert!(Instant::now() < deadline, "Shell view navigation timed out");
            };
            let fv: IFolderView2 = view.cast().unwrap();
            fv.SetViewModeAndIconSize(FVM_ICON, 48).unwrap();
            use crate::workbench::organizer::{apply_icon_size as icon_size, IconResize};
            assert_eq!(icon_size(&fv, None).unwrap(), 48);
            assert!(icon_size(
                &fv,
                Some(IconResize::Exact {
                    expected: 32,
                    target: 96
                })
            )
            .is_err());
            assert_eq!(
                icon_size(
                    &fv,
                    Some(IconResize::Exact {
                        expected: 48,
                        target: 96
                    })
                )
                .unwrap(),
                96
            );
            assert_eq!(icon_size(&fv, None).unwrap(), 96);
            assert_eq!(icon_size(&fv, Some(IconResize::Step(-1))).unwrap(), 80);
            assert_eq!(icon_size(&fv, Some(IconResize::Step(1))).unwrap(), 96);
            assert_eq!(
                icon_size(
                    &fv,
                    Some(IconResize::Exact {
                        expected: 96,
                        target: 48
                    })
                )
                .unwrap(),
                48
            );
            let menu = BackgroundMenu::from_view(&view, POINT { x: 40, y: 40 }).unwrap();
            let rows = menu.items().unwrap();
            assert!(
                rows.iter().any(|i| i.enabled && i.submenu),
                "expected a Windows submenu"
            );
            let entry = rows
                .iter()
                .find(|item| item.enabled && item.submenu)
                .unwrap();
            for left in [false, true] {
                let (info, _) = details(menu.handle.0, entry.index).unwrap();
                let start = if left {
                    GetSystemMetrics(SM_CXSCREEN) - 348
                } else {
                    12
                };
                let parents = RECT {
                    left: start,
                    top: 20,
                    right: start + 323,
                    bottom: 290,
                };
                let x = if left {
                    parents.left - 1
                } else {
                    parents.right + 1
                };
                POPUP_PROBE.with(|probe| probe.set((info.hSubMenu, None, false)));
                let timer = SetTimer(None, 0, 240, Some(inspect_popup));
                assert_ne!(timer, 0);
                let closed = menu
                    .select(entry.index, POINT { x, y: 65 }, Some(parents), left)
                    .unwrap();
                let _ = KillTimer(None, timer);
                let (_, first, cancelled) = POPUP_PROBE.with(|probe| probe.get());
                assert!(
                    cancelled && !closed,
                    "a cancelled submenu keeps the parent menu live"
                );
                let first = first.expect("a native third level was actually shown");
                assert!(
                    first.left >= parents.right
                        || first.top >= parents.bottom
                        || first.right <= parents.left
                        || first.bottom <= parents.top,
                    "native menu covers its parent: {first:?}"
                );
            }
            // Switch the temporary Explorer view to Details using a real Shell-supplied ID.
            let mut changed = false;
            for entry in &rows {
                let (info, _) = details(menu.handle.0, entry.index).unwrap();
                if !entry.submenu {
                    continue;
                }
                menu.extended.forward(
                    WM_INITMENUPOPUP,
                    WPARAM(info.hSubMenu.0 as usize),
                    LPARAM(entry.index as isize),
                );
                let count = GetMenuItemCount(Some(info.hSubMenu));
                for child in 0..count {
                    let (command, label) = details(info.hSubMenu, child as u32).unwrap();
                    if label.to_lowercase().starts_with("details") || label.starts_with("详细信息")
                    {
                        menu.invoke(command.wID).unwrap();
                        changed = true;
                        break;
                    }
                }
                if changed {
                    break;
                }
            }
            assert!(
                changed,
                "Details command absent: {:?}",
                rows.iter().map(|r| r.label.as_str()).collect::<Vec<_>>()
            );
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                pump();
                let mut mode = Default::default();
                let mut size = 0;
                fv.GetViewModeAndIconSize(&mut mode, &mut size).unwrap();
                if mode == FVM_DETAILS {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "invoked view mode was not applied"
                );
            }
            drop(menu);
            browser.Destroy().unwrap();
        }
        OleUninitialize();
    })
    .join();
    std::fs::remove_dir(dir).unwrap();
    result.unwrap();
}
