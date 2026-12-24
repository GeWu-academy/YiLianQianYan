#![cfg_attr(
    all(target_os = "windows", any(not(dev), not(debug_assertions))),
    windows_subsystem = "windows"
)]

// The main binary and the diagnostic fixture share the application modules.
include!("main.rs");
