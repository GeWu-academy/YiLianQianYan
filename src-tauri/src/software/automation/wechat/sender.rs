//! One approved send, scoped to a single loaded conversation. Never fall back to
//! Enter or retry a click. A successful receipt describes the local UI only.
use super::{
    super::{runtime_id, Apartment, Budget},
    identity::{self, error},
    ledger::{self, Evidence, Row},
    surface::{changed, unavailable, Chat, Element, ResultOf, Surface},
};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows::{
    core::BSTR,
    Win32::{
        Foundation::{HWND, POINT},
        UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
};
use yilian_backend::software::{SoftwareError, WechatSendReceipt, WindowIdentity};

#[path = "handoff.rs"]
mod handoff;

struct Guard<'a> {
    cancel: &'a AtomicBool,
    closing: &'a AtomicBool,
}

impl Guard<'_> {
    fn check(&self) -> ResultOf<()> {
        if self.cancel.load(Ordering::Acquire) || self.closing.load(Ordering::Acquire) {
            return Err(error("cancelled", "微信操作已停止"));
        }
        Ok(())
    }
    unsafe fn window(&self, ui: &Surface<'_>) -> ResultOf<()> {
        self.check()?;
        ui.budget.check("wechat_send_recheck")?;
        if identity::verify(ui.target)? != ui.hwnd
            || IsIconic(ui.hwnd).as_bool()
            || !IsWindowVisible(ui.hwnd).as_bool()
        {
            return Err(changed());
        }
        #[cfg(test)]
        if ui.fixture() {
            return Ok(());
        }
        if GetForegroundWindow() != ui.hwnd {
            return Err(error("wechat_focus_changed", "请保持微信主窗口在前台"));
        }
        Ok(())
    }
}

fn exact(value: &BSTR, text: &str) -> bool {
    value.iter().copied().eq(text.encode_utf16())
}
fn uncertain() -> SoftwareError {
    SoftwareError::unknown("已尝试发送，但未能同时确认新增己方消息、输入框清空及无失败标记。请在原会话核对，不会重复发送。")
}

unsafe fn select(ui: &Surface<'_>, guard: &Guard<'_>) -> ResultOf<Chat> {
    if ui.current_only {
        guard.window(ui)?;
        return ui.chat();
    }
    let (row, selection) = ui.recipient()?;
    let key = runtime_id(&row, &ui.budget)?;
    if !selection
        .CurrentIsSelected()
        .map_err(unavailable)?
        .as_bool()
    {
        handoff::switch(ui, guard, &key)?;
    }
    let deadline = Instant::now() + Duration::from_millis(1400);
    loop {
        guard.window(ui)?;
        match ui.chat() {
            Ok(chat) if chat.identity.first() == Some(&key) => return Ok(chat),
            Err(e) if e.code == "wechat_group_unsupported" => return Err(e),
            _ if Instant::now() >= deadline => {
                return Err(error(
                    "wechat_recipient_unverified",
                    "会话列表、聊天标题和输入框没有同时指向指定单聊",
                ))
            }
            _ => thread::sleep(Duration::from_millis(55)),
        }
    }
}

unsafe fn same_chat(ui: &Surface<'_>, expected: &Chat) -> ResultOf<Chat> {
    let current = ui.chat()?;
    if current.identity != expected.identity {
        return Err(changed());
    }
    Ok(current)
}

unsafe fn prepare(ui: &Surface<'_>, guard: &Guard<'_>, chat: &Chat, text: &str) -> ResultOf<bool> {
    let first = chat.editor.CurrentValue().map_err(unavailable)?;
    if !first.is_empty() {
        if exact(&first, text) {
            return Ok(true);
        }
        return Err(error(
            "wechat_draft_conflict",
            "目标聊天中已有不同草稿，已原样保留，未发送",
        ));
    }
    if chat
        .editor
        .CurrentIsReadOnly()
        .map_err(unavailable)?
        .as_bool()
    {
        return Err(error(
            "wechat_editor_readonly",
            "当前聊天输入框只读，未发送",
        ));
    }
    // Selecting a contact can complete before its draft is loaded.
    thread::sleep(Duration::from_millis(120));
    let current = same_chat(ui, chat)?;
    guard.window(ui)?;
    if !current
        .editor
        .CurrentValue()
        .map_err(unavailable)?
        .is_empty()
    {
        return Err(error("wechat_draft_changed", "草稿已变化，未写入或发送"));
    }
    current.editor.SetValue(&BSTR::from(text)).map_err(|_| {
        error(
            "wechat_draft_failed",
            "微信未接受草稿，请核对输入框，未点击发送",
        )
    })?;
    let deadline = Instant::now() + Duration::from_millis(900);
    loop {
        guard.window(ui)?;
        let current = same_chat(ui, chat)?;
        let value = current.editor.CurrentValue().map_err(unavailable)?;
        if exact(&value, text) {
            return Ok(false);
        }
        if !value.is_empty() || Instant::now() >= deadline {
            return Err(error(
                "wechat_draft_unverified",
                "草稿回读与原文不符，已停止，未点击发送",
            ));
        }
        thread::sleep(Duration::from_millis(45));
    }
}

struct Pointer {
    old: POINT,
    point: POINT,
}
impl Drop for Pointer {
    fn drop(&mut self) {
        let mut now = POINT::default();
        unsafe {
            if GetCursorPos(&mut now).is_ok() && now == self.point {
                let _ = SetCursorPos(self.old.x, self.old.y);
            }
        }
    }
}

unsafe fn button_center(button: &Element) -> ResultOf<POINT> {
    let rect = button.CurrentBoundingRectangle().map_err(unavailable)?;
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return Err(changed());
    }
    Ok(POINT {
        x: rect.left + (rect.right - rect.left) / 2,
        y: rect.top + (rect.bottom - rect.top) / 2,
    })
}

unsafe fn verify_hit(ui: &Surface<'_>, element: &Element, point: POINT) -> ResultOf<HWND> {
    let hit = WindowFromPoint(point);
    let mut process = 0;
    if hit.is_invalid()
        || GetAncestor(hit, GA_ROOT) != ui.hwnd
        || GetWindowThreadProcessId(hit, Some(&mut process)) == 0
        || process != ui.target.pid
    {
        return Err(error(
            "wechat_send_obscured",
            "微信发送按钮被其他窗口遮挡，未点击",
        ));
    }
    let mut child = ui.client.ElementFromPoint(point).map_err(unavailable)?;
    // A Qt button may expose its caption as a child. Require the exact
    // previously verified send button in the hit's ancestry, not a matching name.
    let walker = ui.client.RawViewWalker().map_err(unavailable)?;
    for _ in 0..4 {
        ui.owned(&child)?;
        if ui
            .client
            .CompareElements(&child, element)
            .map_err(unavailable)?
            .as_bool()
        {
            return Ok(hit);
        }
        child = walker.GetParentElement(&child).map_err(unavailable)?;
    }
    Err(changed())
}

unsafe fn input_busy() -> bool {
    [
        VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON, VK_MBUTTON,
    ]
    .iter()
    .any(|key| GetAsyncKeyState(key.0.into()) < 0)
}

unsafe fn wait_idle(ui: &Surface<'_>, guard: &Guard<'_>) -> ResultOf<()> {
    #[cfg(test)]
    if ui.fixture() {
        return Ok(());
    }
    let end = Instant::now() + Duration::from_millis(1500);
    let mut previous = POINT::default();
    GetCursorPos(&mut previous).map_err(unavailable)?;
    let mut since = Instant::now();
    while Instant::now() < end {
        guard.window(ui)?;
        let mut now = POINT::default();
        GetCursorPos(&mut now).map_err(unavailable)?;
        if now != previous || input_busy() {
            previous = now;
            since = Instant::now();
        } else if since.elapsed() >= Duration::from_millis(135) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(30));
    }
    Err(error(
        "wechat_input_changed",
        "鼠标或按键仍在使用，未点击发送",
    ))
}

unsafe fn position(point: POINT) -> ResultOf<Pointer> {
    let mut old = POINT::default();
    GetCursorPos(&mut old).map_err(unavailable)?;
    if input_busy() {
        return Err(error("wechat_input_changed", "按键仍在使用，未点击发送"));
    }
    if old != point {
        SetCursorPos(point.x, point.y).map_err(unavailable)?;
    }
    Ok(Pointer { old, point })
}

unsafe fn dispatch(
    ui: &Surface<'_>,
    guard: &Guard<'_>,
    chat: &Chat,
    text: &str,
    button: &Element,
) -> ResultOf<()> {
    let center = button_center(button)?;
    guard.window(ui)?;
    let original_hit = verify_hit(ui, button, center)?;
    // Complete slow UIA reads before taking the pointer.
    let current = same_chat(ui, chat)?;
    let latest = ui.send_button(&current)?;
    if !ui
        .client
        .CompareElements(button, &latest)
        .map_err(unavailable)?
        .as_bool()
        || button_center(&latest)? != center
        || verify_hit(ui, &latest, center)? != original_hit
        || !exact(&current.editor.CurrentValue().map_err(unavailable)?, text)
    {
        return Err(changed());
    }
    guard.window(ui)?;
    #[cfg(test)]
    if ui.fixture() {
        // Test processes run on a non-input desktop. Only the verified synthetic
        // button receives a message, never a physical mouse or keyboard event.
        if original_hit.0 as usize
            != latest.CurrentNativeWindowHandle().map_err(unavailable)?.0 as usize
        {
            return Err(changed());
        }
        PostMessageW(
            Some(original_hit),
            0x00f5,
            Default::default(),
            Default::default(),
        )
        .map_err(|_| uncertain())?;
        return Ok(());
    }
    let _pointer = position(center)?;
    if button_center(&latest)? != center
        || verify_hit(ui, &latest, center)? != original_hit
        || !exact(&current.editor.CurrentValue().map_err(unavailable)?, text)
    {
        return Err(changed());
    }
    click(ui, guard, center, original_hit)
}

unsafe fn click(
    ui: &Surface<'_>,
    guard: &Guard<'_>,
    center: POINT,
    original_hit: HWND,
) -> ResultOf<()> {
    guard.window(ui)?;
    let mut actual = POINT::default();
    if GetCursorPos(&mut actual).is_err()
        || actual != center
        || WindowFromPoint(actual) != original_hit
        || input_busy()
    {
        return Err(error(
            "wechat_input_changed",
            "鼠标或按键状态已变化，未点击发送",
        ));
    }
    guard.check()?;
    let click = [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP].map(|flags| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: flags,
                ..Default::default()
            },
        },
    });
    if SendInput(&click, size_of::<INPUT>() as i32) != click.len() as u32 {
        return Err(uncertain());
    }
    Ok(())
}

unsafe fn verify_sent(
    ui: &Surface<'_>,
    guard: &Guard<'_>,
    chat: &Chat,
    text: &str,
    before: &[Row],
    minute: &str,
    reused_draft: bool,
) -> ResultOf<WechatSendReceipt> {
    let end = Instant::now() + Duration::from_secs(4);
    let digest = ledger::fingerprint(text);
    let mut seen: Option<(Vec<i32>, Instant)> = None;
    while Instant::now() < end {
        thread::sleep(Duration::from_millis(95));
        guard.window(ui)?;
        let current = same_chat(ui, chat)?;
        let after = ui.rows(&current, text, Some(minute))?;
        let draft = current.editor.CurrentValue().map_err(unavailable)?;
        if !draft.is_empty() && !exact(&draft, text) {
            return Err(uncertain());
        }
        match ledger::compare(before, &after, &digest, draft.is_empty()) {
            Evidence::Failed => return Err(uncertain()),
            Evidence::Waiting | Evidence::Inconclusive => seen = None,
            Evidence::Appended(id, append_evidence) => {
                if let Some((previous, since)) = &seen {
                    if previous != id {
                        return Err(uncertain());
                    }
                    if since.elapsed() >= Duration::from_millis(650) {
                        let last = same_chat(ui, chat)?;
                        if !last.editor.CurrentValue().map_err(unavailable)?.is_empty() {
                            return Err(uncertain());
                        }
                        guard.window(ui)?;
                        return Ok(WechatSendReceipt {
                            recipient: ui.name.to_owned(),
                            reused_draft,
                            append_evidence,
                            matched_before: ledger::matches(before, &digest),
                            matched_after: ledger::matches(&after, &digest),
                            editor_cleared: true,
                            outgoing_verified: true,
                            observed_at: SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map_err(|_| uncertain())?
                                .as_millis() as i64,
                        });
                    }
                } else {
                    seen = Some((id.to_owned(), Instant::now()))
                }
            }
        }
    }
    Err(uncertain())
}

pub(in crate::software) fn send(
    target: &WindowIdentity,
    recipient: &str,
    text: &str,
    current_only: bool,
    cancel: &AtomicBool,
    closing: &AtomicBool,
    before_dispatch: &dyn Fn() -> ResultOf<()>,
) -> ResultOf<WechatSendReceipt> {
    let guard = Guard { cancel, closing };
    guard.check()?;
    if recipient.trim().is_empty()
        || text.trim().is_empty()
        || recipient.chars().chain(text.chars()).any(char::is_control)
    {
        return Err(error(
            "invalid_software_value",
            "请指定单聊完整名称和单行正文",
        ));
    }
    let _com = Apartment::enter()?;
    unsafe {
        let mut ui = Surface::new(target, recipient)?;
        ui.current_only = current_only;
        #[cfg(test)]
        if !ui.fixture() {
            return Err(error("fixture_required", "测试只允许受控会话窗口"));
        }
        handoff::restore(&ui, &guard)?;
        handoff::acquire(&ui, &guard)?;
        ui.budget = Budget::new();
        let chat = select(&ui, &guard)?;
        let reused = prepare(&ui, &guard, &chat, text)?;
        ui.budget = Budget::new();
        wait_idle(&ui, &guard)?;
        before_dispatch()?;
        guard.window(&ui)?;
        let current = same_chat(&ui, &chat)?;
        let button = ui.send_button(&current)?;
        let before = ui.rows(&current, text, None)?;
        let minute = super::surface::local_minute();
        dispatch(&ui, &guard, &current, text, &button)?;
        ui.budget = Budget::new();
        // Past this point even a lost permission, a closed window or a provider
        // timeout cannot establish that the user-visible action did not happen.
        verify_sent(&ui, &guard, &current, text, &before, &minute, reused).map_err(|_| uncertain())
    }
}
