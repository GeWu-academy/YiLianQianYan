//! Cross-process dock tests on a private Win32 desktop. No app discovery or input simulation.
#[path = "../workbench/tests/private_desktop.rs"]
mod private_desktop;
use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Command, Stdio},
};
use windows::{
    core::w,
    Win32::{
        Foundation::{LPARAM, WPARAM},
        System::StationsAndDesktops::{SetThreadDesktop, HDESK},
    },
};

unsafe fn window(x: i32, width: i32) -> HWND {
    CreateWindowExW(
        Default::default(),
        w!("STATIC"),
        w!("Private software mount fixture"),
        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
        x,
        40,
        width,
        540,
        None,
        None,
        None,
        None,
    )
    .unwrap()
}

unsafe fn run_target() {
    let hwnd = window(42, 540);
    let raw = hwnd.0 as usize;
    println!("private-target:{raw}");
    std::io::stdout().flush().unwrap();
    std::thread::spawn(move || {
        // The controller owns stdin. When it exits (including a panic), release our fixture.
        let _ = std::io::stdin().read(&mut [0u8]);
        let _ = PostMessageW(Some(HWND(raw as _)), WM_CLOSE, WPARAM(0), LPARAM(0));
    });
    let mut message = MSG::default();
    while IsWindow(Some(hwnd)).as_bool() && GetMessageW(&mut message, None, 0, 0).0 > 0 {
        DispatchMessageW(&message);
    }
}

#[test]
fn mounted_window_stays_minimized_or_hidden_through_relayout_and_detach() {
    let Some(desktop) = private_desktop::fixture("YiLianDock") else {
        return;
    };
    let handle = desktop.0 as usize;
    let test = std::thread::current().name().unwrap().to_owned();
    std::thread::spawn(move || unsafe {
        SetThreadDesktop(HDESK(handle as _)).unwrap();
        const TARGET: &str = "YILIAN_PRIVATE_DOCK_TARGET";
        if std::env::var_os(TARGET).is_some() {
            return run_target();
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &test, "--nocapture"])
            .env(TARGET, "1")
            .stdout(Stdio::piped())
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let raw = BufReader::new(child.stdout.as_mut().unwrap())
            .lines()
            .find_map(|line| {
                line.unwrap()
                    .split_once("private-target:")?
                    .1
                    .trim()
                    .parse::<usize>()
                    .ok()
            })
            .unwrap();
        let hwnd = HWND(raw as _);
        let target = identity::read_identity(hwnd).unwrap();
        assert_eq!(target.pid, child.id());
        let parent = window(80, 980);
        let mut original = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        GetWindowPlacement(hwnd, &mut original).unwrap();
        let host = NativeSoftwareHost::new();
        let viewport = Viewport {
            x: 24,
            y: 28,
            width: 316,
            height: 170,
        };
        // A correct rectangle alone does not prove that the target is usable.
        // Put a third window behind the pair and another one in front of both.
        let behind = window(12, 490);
        let ahead = window(8, 400);
        let order = |window, after| {
            SetWindowPos(
                window,
                Some(after),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOMOVE | SWP_NOSIZE,
            )
            .unwrap();
        };
        order(parent, ahead);
        order(behind, parent);
        order(hwnd, parent);
        assert_eq!(GetWindow(parent, GW_HWNDNEXT).unwrap(), hwnd);
        let mut actual = windows::Win32::Foundation::RECT::default();
        GetWindowRect(hwnd, &mut actual).unwrap();
        assert!(
            !dock::at_bounds(parent, hwnd, actual),
            "the host covers this target"
        );
        let foreground = GetForegroundWindow();
        host.set_parent(parent.0 as u64).unwrap();
        assert_eq!(
            host.present(&target, "embedded", Some(viewport))
                .unwrap()
                .mode,
            "embedded"
        );
        assert_eq!(GetWindow(ahead, GW_HWNDNEXT).unwrap(), hwnd);
        assert_eq!(GetWindow(hwnd, GW_HWNDNEXT).unwrap(), parent);
        assert_eq!(GetWindow(parent, GW_HWNDNEXT).unwrap(), behind);
        assert_eq!(GetForegroundWindow(), foreground, "no foreground change");
        for window in [hwnd, parent] {
            assert_eq!(
                GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOPMOST.0 as isize,
                0
            );
        }
        host.release(&target).unwrap();
        assert_eq!(GetWindow(ahead, GW_HWNDNEXT).unwrap(), parent);
        assert_eq!(GetWindow(parent, GW_HWNDNEXT).unwrap(), hwnd);
        assert_eq!(GetWindow(hwnd, GW_HWNDNEXT).unwrap(), behind);
        assert_eq!(GetForegroundWindow(), foreground, "release keeps focus");
        DestroyWindow(ahead).unwrap();
        DestroyWindow(behind).unwrap();
        for hide in [false, true] {
            host.set_parent(parent.0 as u64).unwrap();
            let embedded = host.present(&target, "embedded", Some(viewport)).unwrap();
            assert_eq!(embedded.mode, "embedded");
            let _ = ShowWindowAsync(hwnd, if hide { SW_HIDE } else { SW_SHOWMINNOACTIVE });
            assert!(wait_for_window_state(&target, |w| if hide {
                !IsWindowVisible(w).as_bool()
            } else {
                IsIconic(w).as_bool()
            })
            .unwrap());
            let after = host
                .present(&target, "embedded", Some(Viewport { x: 84, ..viewport }))
                .unwrap();
            assert_eq!(after.mode, "embedded");
            assert_eq!(
                (after.visible, after.minimized),
                (!hide, !hide),
                "automatic resize must not reopen the target"
            );
            if hide {
                host.suspend_embedding().unwrap();
            } else {
                host.present(&target, "independent", None).unwrap();
            }
            let after = host.verify(&target).unwrap();
            assert_eq!(after.mode, "independent");
            assert_eq!(
                (after.visible, after.minimized),
                (!hide, !hide),
                "detaching must preserve the user's visibility choice"
            );
            let mut restored = original;
            GetWindowPlacement(hwnd, &mut restored).unwrap();
            assert_eq!(restored.rcNormalPosition, original.rcNormalPosition);
            // A deliberate new mount may reveal the target. An explicit release
            // must then recover the hidden/minimized state that preceded this mount.
            host.set_parent(parent.0 as u64).unwrap();
            let visible = host.present(&target, "embedded", Some(viewport)).unwrap();
            assert!(visible.visible && !visible.minimized && visible.mode == "embedded");
            host.release(&target).unwrap();
            let after = host.verify(&target).unwrap();
            assert_eq!((after.visible, after.minimized), (!hide, !hide));
            let focused = host.present(&target, "focus", None).unwrap();
            assert!(
                focused.visible && !focused.minimized,
                "explicit recovery still opens the target"
            );
        }
        drop(child.stdin.take());
        assert!(child.wait().unwrap().success());
        DestroyWindow(parent).unwrap();
    })
    .join()
    .unwrap();
}
