//! Restore and transfer focus only at the beginning of the approved action.
//! A later focus change belongs to the user and must stop the action.
use super::*;
use windows::Win32::UI::Accessibility::{IUIAutomationInvokePattern, UIA_InvokePatternId};

pub(super) unsafe fn restore(ui: &Surface<'_>, guard: &Guard<'_>) -> ResultOf<()> {
    guard.check()?;
    let hwnd = identity::verify(ui.target)?;
    if hwnd != ui.hwnd {
        return Err(changed());
    }
    if IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() {
        if crate::software::recovery::wechat(ui.target) {
            if !IsWindowVisible(hwnd).as_bool() {
                return Err(error("wechat_window_hidden", "请从托盘打开微信主窗口。"));
            }
            crate::software::recovery::wake(ui.target)?;
        } else {
            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
        }
        let deadline = Instant::now() + Duration::from_millis(1500);
        while IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            guard.check()?;
            if Instant::now() >= deadline || identity::verify(ui.target)? != hwnd {
                return Err(error(
                    "wechat_window_hidden",
                    "微信主窗口未恢复，请打开主窗口",
                ));
            }
            thread::sleep(Duration::from_millis(35));
        }
    }
    Ok(())
}

fn focus_lost() -> SoftwareError {
    error("wechat_focus_changed", "微信无法保持前台，未点击发送")
}

pub(super) unsafe fn acquire(ui: &Surface<'_>, guard: &Guard<'_>) -> ResultOf<()> {
    let (row, selected) = ui.recipient()?;
    guard.check()?;
    #[cfg(test)]
    if ui.fixture() {
        return Ok(());
    }
    let foreground = GetForegroundWindow();
    let allowed = |window: HWND| {
        if window.is_invalid() || window == ui.hwnd {
            return true;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(window, Some(&mut pid));
        pid == std::process::id()
    };
    if !allowed(foreground) {
        return Err(focus_lost());
    }
    if identity::verify(ui.target)? != ui.hwnd {
        return Err(changed());
    }
    if foreground != ui.hwnd {
        let _ = SetForegroundWindow(ui.hwnd);
    }
    let end = Instant::now() + Duration::from_millis(1650);
    let mut stable = None;
    let mut focus_requested = false;
    while Instant::now() < end {
        guard.check()?;
        let current = GetForegroundWindow();
        if current == ui.hwnd {
            if stable.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(120) {
                return guard.window(ui);
            }
        } else {
            stable = None;
            if !allowed(current) {
                return Err(focus_lost());
            }
            if !focus_requested
                && end.saturating_duration_since(Instant::now()) < Duration::from_millis(1480)
            {
                // UIA SetFocus works when foreground activation alone is denied by Qt.
                // Never focus an editor from another chat.
                let focus = if selected.CurrentIsSelected().map_err(unavailable)?.as_bool() {
                    ui.chat()?.editor_element
                } else {
                    row.clone()
                };
                if !allowed(GetForegroundWindow()) || identity::verify(ui.target)? != ui.hwnd {
                    return Err(focus_lost());
                }
                guard.check()?;
                let _ = focus.SetFocus();
                focus_requested = true;
            }
        }
        thread::sleep(Duration::from_millis(30));
    }
    Err(focus_lost())
}

unsafe fn selected(ui: &Surface<'_>, guard: &Guard<'_>, key: &[i32]) -> ResultOf<bool> {
    let end = Instant::now() + Duration::from_millis(385);
    loop {
        guard.window(ui)?;
        let (current, selection) = ui.recipient()?;
        if runtime_id(&current, &ui.budget)? != key {
            return Err(changed());
        }
        if selection
            .CurrentIsSelected()
            .map_err(unavailable)?
            .as_bool()
        {
            return Ok(true);
        }
        if Instant::now() >= end {
            return Ok(false);
        }
        thread::sleep(Duration::from_millis(50));
    }
}

pub(super) unsafe fn switch(ui: &Surface<'_>, guard: &Guard<'_>, key: &[i32]) -> ResultOf<()> {
    guard.window(ui)?;
    let (row, selection) = ui.recipient()?;
    if runtime_id(&row, &ui.budget)? != key {
        return Err(changed());
    }
    let _ = selection.Select();
    if selected(ui, guard, key)? {
        return Ok(());
    }
    if let Ok(pattern) = row.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
    {
        guard.window(ui)?;
        let _ = pattern.Invoke();
        if selected(ui, guard, key)? {
            return Ok(());
        }
    }
    // Some Qt lists acknowledge Select and Invoke without changing the chat.
    // Only the verified contact row can receive this navigation click.
    #[cfg(not(test))]
    {
        wait_idle(ui, guard)?;
        let (current, selection) = ui.recipient()?;
        if runtime_id(&current, &ui.budget)? != key
            || current.CurrentIsOffscreen().map_err(unavailable)?.as_bool()
        {
            return Err(changed());
        }
        if selection
            .CurrentIsSelected()
            .map_err(unavailable)?
            .as_bool()
        {
            return Ok(());
        }
        let center = button_center(&current)?;
        let hit = verify_hit(ui, &current, center)?;
        let pointer = position(center)?;
        guard.window(ui)?;
        let (last, selection) = ui.recipient()?;
        if runtime_id(&last, &ui.budget)? != key
            || button_center(&last)? != center
            || verify_hit(ui, &last, center)? != hit
        {
            return Err(changed());
        }
        if !selection
            .CurrentIsSelected()
            .map_err(unavailable)?
            .as_bool()
        {
            click(ui, guard, center, hit)
                .map_err(|_| error("wechat_selection_failed", "未能切换到指定微信单聊"))?;
        }
        drop(pointer);
        if selected(ui, guard, key)? {
            return Ok(());
        }
    }
    Err(error("wechat_selection_failed", "微信未切换到指定单聊"))
}
