//! Read just the Windows 11 taskbar CalendarView. Never inspect notification text.
use super::{Anchor, Selection};
use std::path::Path;
use windows::{
    core::{Interface, BSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND, RECT},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            Variant::VARIANT,
        },
        UI::{
            Accessibility::*,
            WindowsAndMessaging::{
                GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
                IsWindowVisible,
            },
        },
    },
};

pub(super) fn shell() -> Option<isize> {
    unsafe {
        let h = GetForegroundWindow();
        if h.is_invalid() || !IsWindowVisible(h).as_bool() {
            return None;
        }
        let mut class = [0; 64];
        let n = GetClassNameW(h, &mut class);
        if !class[..n as usize]
            .iter()
            .copied()
            .eq("Windows.UI.Core.CoreWindow".encode_utf16())
        {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0; 1024];
        let mut size = buf.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(process);
        result.ok()?;
        let path = String::from_utf16_lossy(&buf[..size as usize]);
        let name = Path::new(&path).file_name()?.to_str()?;
        (name.eq_ignore_ascii_case("ShellExperienceHost.exe")
            || name.eq_ignore_ascii_case("ShellHost.exe"))
        .then_some(h.0 as isize)
    }
}

fn month_title(text: &str) -> Option<(i32, i32)> {
    let values: Vec<i32> = text
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|s| s.parse().ok())
        .collect();
    let year = *values.iter().find(|v| (1000..=9999).contains(*v))?;
    let month = values
        .iter()
        .copied()
        .find(|v| (1..=12).contains(v))
        .or_else(|| {
            let lower = text.to_ascii_lowercase();
            [
                "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
            ]
            .iter()
            .position(|name| lower.contains(name))
            .map(|i| i as i32 + 1)
        })?;
    Some((year, month))
}

// The grid can show days from adjacent months without updating HeaderButton.
// The centre week stays inside the labelled month, including after paging.
fn cell_date(year: i32, month: i32, day: i32, index: i32, middle: i32) -> Option<String> {
    if !(1..=31).contains(&day) || !(1..=31).contains(&middle) || !(0..42).contains(&index) {
        return None;
    }
    let offset = if index < 17 && day > middle {
        -1
    } else if index > 17 && day < middle {
        1
    } else {
        0
    };
    let m = month - 1 + offset;
    Some(format!(
        "{:04}-{:02}-{day:02}",
        year + m.div_euclid(12),
        m.rem_euclid(12) + 1
    ))
}

unsafe fn number(element: &IUIAutomationElement) -> Option<i32> {
    element
        .CurrentName()
        .ok()?
        .to_string()
        .trim_matches(|c: char| !c.is_ascii_digit())
        .parse()
        .ok()
}

unsafe fn selected(calendar: &IUIAutomationElement, year: i32, month: i32) -> Option<String> {
    let pattern = calendar
        .GetCurrentPatternAs::<IUIAutomationSelectionPattern>(UIA_SelectionPatternId)
        .ok()?;
    let chosen = pattern.GetCurrentSelection().ok()?.GetElement(0).ok()?;
    if chosen.CurrentIsOffscreen().ok()?.as_bool() {
        return None;
    }
    let cell = chosen
        .GetCurrentPatternAs::<IUIAutomationGridItemPattern>(UIA_GridItemPatternId)
        .ok()?;
    let grid = calendar
        .GetCurrentPatternAs::<IUIAutomationGridPattern>(UIA_GridPatternId)
        .ok()?;
    let anchor = grid.GetItem(2, 3).ok()?;
    cell_date(
        year,
        month,
        number(&chosen)?,
        cell.CurrentRow().ok()? * 7 + cell.CurrentColumn().ok()?,
        number(&anchor)?,
    )
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub(super) fn observe(raw: isize) -> Option<Anchor> {
    let h = HWND(raw as _);
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        let _apartment = Apartment;
        let client: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
        client.SetConnectionTimeout(450).ok()?;
        client.SetTransactionTimeout(450).ok()?;
        client.SetAutoSetFocus(false).ok()?;
        let ui: IUIAutomation = client.cast().ok()?;
        let root = ui.ElementFromHandle(h).ok()?;
        let find = |parent: &IUIAutomationElement, id: &str| {
            let condition = ui
                .CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(BSTR::from(id)))
                .ok()?;
            parent.FindFirst(TreeScope_Descendants, &condition).ok()
        };
        let calendar = find(&root, "CalendarControl")?;
        if calendar.CurrentClassName().ok()?.to_string() != "CalendarView"
            || calendar.CurrentIsOffscreen().ok()?.as_bool()
        {
            return None;
        }
        let bounds = calendar.CurrentBoundingRectangle().ok()?;
        let mut panel = RECT::default();
        GetWindowRect(h, &mut panel).ok()?;
        if bounds.bottom - bounds.top < 100 || bounds.right <= bounds.left {
            return None;
        }
        let header = find(&calendar, "HeaderButton")?;
        let (year, month) = month_title(&header.CurrentName().ok()?.to_string())?;
        let date = selected(&calendar, year, month);
        Some(Anchor {
            handle: raw,
            left: panel.left,
            right: panel.right,
            top: bounds.top,
            bottom: bounds.bottom,
            selection: Selection {
                month: format!("{year:04}-{month:02}"),
                date,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "interactive opt-in: open the system calendar and choose dates"]
    fn observe_live_taskbar_calendar() {
        let start = std::time::Instant::now();
        let mut last = None;
        let mut chosen = std::collections::HashSet::new();
        println!("READY");
        while start.elapsed() < std::time::Duration::from_secs(12) {
            let next = shell().and_then(observe);
            if last != next {
                if let Some(anchor) = next.as_ref() {
                    println!(
                        "calendar {} {:?}",
                        anchor.selection.month, anchor.selection.date
                    );
                    if let Some(ref date) = anchor.selection.date {
                        chosen.insert(date.clone());
                    }
                } else if chosen.len() >= 2 {
                    break;
                }
                last = next;
            }
            std::thread::sleep(std::time::Duration::from_millis(90));
        }
        assert!(chosen.len() >= 2);
        assert!(shell().is_none());
    }

    #[test]
    fn taskbar_calendar_cross_year_cells() {
        assert_eq!(
            month_title("\u{200e}2026\u{200e}年\u{200e}12\u{200e}月"),
            Some((2026, 12))
        );
        assert_eq!(month_title("January 2027"), Some((2027, 1)));
        assert_eq!(month_title("2026年"), None);
        assert_eq!(cell_date(2026, 12, 1, 32, 17).unwrap(), "2027-01-01");
        assert_eq!(cell_date(2026, 12, 19, 19, 17).unwrap(), "2026-12-19");
        assert_eq!(cell_date(2027, 1, 31, 10, 7).unwrap(), "2026-12-31");
        assert_eq!(cell_date(2028, 2, 29, 30, 16).unwrap(), "2028-02-29");
        assert_eq!(cell_date(2028, 2, 0, 1, 16), None);
    }
}
