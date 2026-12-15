//! Respect Qt's hidden state. A visible HWND alone does not mean the app has reopened.
use super::{
    automation,
    identity::{self, error},
    mount::wait_for_window_state,
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::WindowsAndMessaging::*,
};
use yilian_backend::software::{SoftwareError, WindowIdentity, WindowState};
pub(super) fn wechat(t: &WindowIdentity) -> bool {
    let exe = t
        .executable
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(exe.as_str(), "weixin.exe" | "wechat.exe")
        && (t.class_name == "WeChatMainWndForPC"
            || (t.class_name.starts_with("Qt") && t.class_name.ends_with("QWindowIcon")))
}
fn ready(hwnd: HWND) -> Result<(), SoftwareError> {
    unsafe {
        if GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_DISABLED.0 as isize != 0 {
            return Err(error(
                "wechat_modal",
                "微信正在等待其他对话框，请先在微信中处理弹窗。",
            ));
        }
        if SendMessageTimeoutW(
            hwnd,
            WM_NULL,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT | SMTO_BLOCK,
            650,
            None,
        )
        .0 == 0
        {
            return Err(error(
                "wechat_not_responding",
                "微信暂时没有响应。已停止调整窗口，可以断开会话或从托盘重新打开微信。",
            ));
        }
    }
    Ok(())
}
pub(super) fn wake(t: &WindowIdentity) -> Result<HWND, SoftwareError> {
    let hwnd = identity::verify(t)?;
    ready(hwnd)?;
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            // Let WeChat update its own visibility, input and close state.
            if automation::tray::restore(t).is_none() {
                return Err(error("wechat_in_tray","微信已收进托盘。请双击任务栏右下角的微信图标打开主窗口，再重试，无需重新登记。"));
            }
        } else if IsIconic(hwnd).as_bool() {
            PostMessageW(
                Some(hwnd),
                WM_SYSCOMMAND,
                WPARAM(SC_RESTORE as usize),
                LPARAM(0),
            )
            .map_err(|_| {
                error(
                    "wechat_restore_failed",
                    "微信没有接受恢复请求，请点击任务栏中的微信。",
                )
            })?;
        }
        if !wait_for_window_state(t, |h| {
            IsWindowVisible(h).as_bool() && !IsIconic(h).as_bool()
        })? {
            return Err(error(
                "wechat_restore_failed",
                "微信未恢复。请双击托盘里的微信图标，再点「连接其他窗口」选择主窗口。",
            ));
        }
    }
    let hwnd = identity::verify(t)?;
    ready(hwnd)?;
    Ok(hwnd)
}

pub(super) fn close(
    t: &WindowIdentity,
    mut state: WindowState,
) -> Result<WindowState, SoftwareError> {
    if !wechat(t) || state.mode != "independent" || !state.visible {
        return Err(error(
            "wechat_window_unavailable",
            "当前没有可关闭的独立微信主窗口。",
        ));
    }
    let hwnd = identity::verify(t)?;
    ready(hwnd)?;
    unsafe {
        PostMessageW(
            Some(hwnd),
            WM_SYSCOMMAND,
            WPARAM(SC_CLOSE as usize),
            LPARAM(0),
        )
        .map_err(|_| error("wechat_close_failed", "微信没有接受关闭请求。"))?;
    }
    match wait_for_window_state(t, |h| unsafe { !IsWindowVisible(h).as_bool() }) {
        Ok(true) => {}
        Err(e) if e.code == "window_closed" => state.mode = "closed".into(),
        Err(e) => return Err(e),
        Ok(false) => {
            return Err(error(
                "wechat_close_pending",
                "窗口仍可见，请查看微信是否弹出了确认提示。没有强制结束进程。",
            ))
        }
    }
    state.visible = false;
    state.focused = false;
    state.minimized = false;
    Ok(state)
}
