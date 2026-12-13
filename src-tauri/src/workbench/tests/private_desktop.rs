//! The parent owns the desktop. Shell and accessibility providers can start COM
//! worker threads that outlive their test's STA; process exit releases those threads.
use std::{env, process::Command};
use windows::{
    core::{HSTRING, PCWSTR},
    Win32::System::{
        StationsAndDesktops::{
            CloseDesktop, CreateDesktopW, GetThreadDesktop, OpenDesktopW, SetThreadDesktop,
            DESKTOP_CONTROL_FLAGS, HDESK,
        },
        Threading::GetCurrentThreadId,
    },
};

const CHILD_TEST: &str = "YILIAN_PRIVATE_DESKTOP_CHILD_TEST";
const DESKTOP_NAME: &str = "YILIAN_PRIVATE_FIXTURE_DESKTOP";

pub(super) fn fixture(prefix: &str) -> Option<HDESK> {
    let thread = std::thread::current();
    let name = thread.name().expect("libtest test name");
    if env::var(CHILD_TEST).as_deref() == Ok(name) {
        let desktop = HSTRING::from(env::var(DESKTOP_NAME).unwrap());
        // This process runs exactly one fixture. Windows releases its handle
        // together with every helper thread when the executable exits.
        return Some(unsafe {
            OpenDesktopW(&desktop, DESKTOP_CONTROL_FLAGS(0), false, 0x000f01ff).unwrap()
        });
    }

    let desktop_name = format!("{prefix}-{}-{}", std::process::id(), unsafe {
        GetCurrentThreadId()
    });
    let desktop = unsafe {
        let caller = GetThreadDesktop(GetCurrentThreadId()).unwrap();
        let created = CreateDesktopW(
            &HSTRING::from(&desktop_name),
            PCWSTR::null(),
            None,
            DESKTOP_CONTROL_FLAGS(0),
            0x000f01ff,
            None,
        )
        .unwrap();
        SetThreadDesktop(caller).unwrap();
        created
    };
    let output = Command::new(env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env(CHILD_TEST, name)
        .env(DESKTOP_NAME, &desktop_name)
        .output();
    unsafe {
        CloseDesktop(desktop).unwrap();
    }
    let child = output.unwrap();
    let stdout = String::from_utf8_lossy(&child.stdout);
    assert!(
        child.status.success() && stdout.contains("1 passed"),
        "fixture {name}: {stdout}\n{}",
        String::from_utf8_lossy(&child.stderr)
    );
    None
}
