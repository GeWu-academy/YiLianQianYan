//! A packaged app can render inside ApplicationFrameHost. Pin the exact direct
//! content child instead of trusting all UIA providers below the outer window.
use super::{error, identity, SoftwareError, WindowIdentity};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{FindWindowExW, GetParent, IsWindowVisible},
    },
};

fn system_frame(target: &WindowIdentity) -> bool {
    if target.class_name != "ApplicationFrameWindow" {
        return false;
    }
    std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .and_then(|p| {
            p.join("System32")
                .join("ApplicationFrameHost.exe")
                .canonicalize()
                .ok()
        })
        .is_some_and(|p| p.to_string_lossy().eq_ignore_ascii_case(&target.executable))
}
fn content_process(host: &WindowIdentity, child: &WindowIdentity) -> bool {
    child.class_name == "Windows.UI.Core.CoreWindow"
        && child.pid != host.pid
        && std::env::var_os("ProgramFiles")
            .map(std::path::PathBuf::from)
            .and_then(|p| p.canonicalize().ok().map(|base| base.join("WindowsApps")))
            .is_some_and(|p| {
                child
                    .executable
                    .to_lowercase()
                    .starts_with(&format!("{}\\", p.to_string_lossy().to_lowercase()))
            })
}

pub(super) fn resolve(target: &WindowIdentity) -> Result<WindowIdentity, SoftwareError> {
    let frame = identity::verify(target)?;
    if !system_frame(target) {
        return Ok(target.clone());
    }
    unsafe {
        let child = FindWindowExW(
            Some(frame),
            None,
            w!("Windows.UI.Core.CoreWindow"),
            PCWSTR::null(),
        )
        .map_err(|_| {
            error(
                "hosted_window_unavailable",
                "宿主没有可用的应用子窗口。请恢复应用到当前桌面后重新观察。",
            )
        })?;
        if FindWindowExW(
            Some(frame),
            Some(child),
            w!("Windows.UI.Core.CoreWindow"),
            PCWSTR::null(),
        )
        .is_ok()
            || GetParent(child).ok() != Some(frame)
            || !IsWindowVisible(child).as_bool()
        {
            return Err(error(
                "hosted_window_ambiguous",
                "无法唯一确认前台应用的可见内容窗口",
            ));
        }
        let content = identity::read_identity(child)?;
        if !content_process(target, &content) {
            return Err(error(
                "foreign_control",
                "应用内容窗口不属于受支持的系统托管应用",
            ));
        }
        Ok(content)
    }
}
pub(super) fn verify(
    target: &WindowIdentity,
    pinned: &WindowIdentity,
) -> Result<HWND, SoftwareError> {
    if target == pinned {
        return identity::verify(target);
    }
    if resolve(target)? != *pinned {
        return Err(error(
            "stale_observation",
            "宿主的应用子窗口已经更换，请重新观察",
        ));
    }
    identity::verify(pinned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_window_cannot_become_a_host_by_class_alone() {
        let window = WindowIdentity {
            hwnd: "1".into(),
            pid: 1,
            process_started_at: 1,
            executable: r"C:\temp\ApplicationFrameHost.exe".into(),
            class_name: "ApplicationFrameWindow".into(),
        };
        assert!(!system_frame(&window));
        let mut child = window.clone();
        child.class_name = "Windows.UI.Core.CoreWindow".into();
        child.pid = 2;
        assert!(!content_process(&window, &child));
    }
}
