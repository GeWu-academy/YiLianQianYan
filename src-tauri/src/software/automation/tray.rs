//! Invoke only an unambiguous WeChat notification icon, never a taskbar button.
use super::{client, identity, Apartment, Budget};
use windows::{
    core::PCWSTR,
    Win32::UI::{Accessibility::*, WindowsAndMessaging::*},
};
use yilian_backend::software::WindowIdentity;

fn matches_icon(class: &str, name: &str) -> bool {
    matches!(
        class,
        "SystemTray.NormalIconView" | "SystemTray.IconView" | "ToolbarWindow32"
    ) && matches!(name.trim(), "微信" | "微信电脑版" | "Weixin" | "WeChat")
}

pub(in crate::software) fn restore(target: &WindowIdentity) -> Option<()> {
    let _apt = Apartment::enter().ok()?;
    let budget = Budget::new();
    let automation = client(&budget).ok()?;
    let mut match_icon: Option<IUIAutomationElement> = None;
    unsafe {
        let condition = automation.CreateTrueCondition().ok()?;
        for class in [
            "Shell_TrayWnd",
            "TopLevelWindowForOverflowXamlIsland",
            "NotifyIconOverflowWindow",
        ] {
            let wide: Vec<u16> = class.encode_utf16().chain([0]).collect();
            let Ok(tray) = FindWindowW(PCWSTR(wide.as_ptr()), None) else {
                continue;
            };
            let Ok(root) = automation.ElementFromHandle(tray) else {
                continue;
            };
            let Ok(list) = root.FindAll(TreeScope_Descendants, &condition) else {
                continue;
            };
            for i in 0..list.Length().ok()?.min(400) {
                budget.check("tray_lookup").ok()?;
                let Ok(item) = list.GetElement(i) else {
                    continue;
                };
                let Ok(class) = item.CurrentClassName() else {
                    continue;
                };
                let class = class.to_string();
                if !class.starts_with("SystemTray.") && class != "ToolbarWindow32" {
                    continue;
                }
                let Ok(name) = item.CurrentName() else {
                    continue;
                };
                if matches_icon(&class, &name.to_string()) {
                    if match_icon.is_some() {
                        return None;
                    }
                    match_icon = Some(item);
                }
            }
        }
        let icon = match_icon?;
        let action = icon
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .ok()?;
        budget.check("tray_activate").ok()?;
        if IsWindowVisible(identity::verify(target).ok()?).as_bool() {
            return Some(());
        }
        action.Invoke().ok()
    }
}
#[test]
fn only_exact_wechat_notification_icon_is_accepted() {
    assert!(matches_icon("SystemTray.NormalIconView", "微信"));
    assert!(!matches_icon(
        "Taskbar.TaskListButtonAutomationPeer",
        "微信"
    ));
    assert!(!matches_icon("SystemTray.NormalIconView", "企业微信"));
}
