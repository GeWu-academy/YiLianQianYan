//! UIA metadata only. No pixels, OCR or permission escalation for conversation reads.
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ClientToScreen,
    UI::{
        Accessibility::IUIAutomationElement,
        WindowsAndMessaging::{GetClientRect, IsIconic, IsWindowVisible},
    },
};
use yilian_backend::software::ChatRow;

pub(super) struct Frame {
    screen: Option<RECT>,
    list: Option<RECT>,
}

fn relative(screen: RECT, row: RECT) -> Option<[f64; 4]> {
    let w = f64::from(screen.right - screen.left);
    let h = f64::from(screen.bottom - screen.top);
    if w <= 0. || h <= 0. {
        return None;
    }
    let x = f64::from(row.left.max(screen.left) - screen.left) / w;
    let y = f64::from(row.top.max(screen.top) - screen.top) / h;
    let right = f64::from(row.right.min(screen.right) - screen.left) / w;
    let bottom = f64::from(row.bottom.min(screen.bottom) - screen.top) / h;
    (right > x && bottom > y).then_some([x, y, right - x, bottom - y])
}
fn category(class: &str) -> &'static str {
    match class {
        "mmui::ChatItemView" => "separator",
        "mmui::ChatTextItemView" => "text",
        c if c.contains("Image") => "image",
        c if c.contains("Voice") => "voice",
        c if c.contains("File") => "file",
        _ => "other",
    }
}
fn timestamp(text: &str) -> bool {
    let Some((h, m)) = text
        .split_whitespace()
        .next_back()
        .unwrap_or("")
        .split_once(':')
    else {
        return false;
    };
    h.len() <= 2
        && m.len() == 2
        && h.parse::<u8>().is_ok_and(|v| v < 24)
        && m.parse::<u8>().is_ok_and(|v| v < 60)
}
impl Frame {
    pub(super) unsafe fn new(hwnd: HWND, list: &IUIAutomationElement) -> Self {
        let mut r = RECT::default();
        let mut p = POINT::default();
        let screen = if IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && GetClientRect(hwnd, &mut r).is_ok()
            && ClientToScreen(hwnd, &mut p).as_bool()
        {
            Some(RECT {
                left: p.x,
                top: p.y,
                right: p.x + r.right,
                bottom: p.y + r.bottom,
            })
        } else {
            None
        };
        Self {
            screen,
            list: list.CurrentBoundingRectangle().ok(),
        }
    }
    pub(super) unsafe fn describe(
        &self,
        row: &IUIAutomationElement,
        text: &str,
        pid: u32,
    ) -> ChatRow {
        let class = row
            .CachedClassName()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let kind = category(&class);
        let bounds = self
            .screen
            .zip(row.CachedBoundingRectangle().ok())
            .and_then(|(s, r)| relative(s, r));
        let mut entry = ChatRow {
            text: text.to_owned(),
            kind: kind.into(),
            bounds,
            sender: None,
            time: None,
            direction: None,
        };
        if kind == "separator" {
            if timestamp(text) {
                entry.time = Some(text.to_owned());
            }
            return entry;
        }
        let Ok(children) = row.GetCachedChildren() else {
            return entry;
        };
        for n in 0..children.Length().unwrap_or_default().min(24) {
            let Ok(item) = children.GetElement(n) else {
                continue;
            };
            if item.CachedProcessId().ok() != Some(pid as i32)
                || item.CachedIsPassword().map_or(true, |v| v.as_bool())
            {
                continue;
            }
            let key = format!(
                "{} {}",
                item.CachedClassName().unwrap_or_default(),
                item.CachedAutomationId().unwrap_or_default()
            )
            .to_lowercase();
            let value = item.CachedName().map(|v| v.to_string()).unwrap_or_default();
            let label = value.trim();
            if (key.contains("nickname") || key.contains("sendername"))
                && !label.is_empty()
                && label.chars().count() <= 64
            {
                entry.sender = Some(label.into());
            }
            if key.contains("time") && timestamp(label) && label.len() < 48 {
                entry.time = Some(label.into())
            }
            if key.contains("avatar") && self.screen.is_some() {
                if let Some((list, rect)) = self.list.zip(item.CachedBoundingRectangle().ok()) {
                    let width = list.right - list.left;
                    if width > 0
                        && rect.left >= list.left
                        && rect.right <= list.right
                        && rect.right > rect.left
                    {
                        if rect.left > list.right - width / 4 {
                            entry.direction = Some("right".into())
                        }
                        if rect.right < list.left + width / 4 {
                            entry.direction = Some("left".into())
                        }
                    }
                }
            }
        }
        entry
    }
}

#[test]
fn clipped_rows_and_timestamp_separators() {
    let screen = RECT {
        left: 100,
        top: 50,
        right: 300,
        bottom: 250,
    };
    assert_eq!(
        relative(
            screen,
            RECT {
                left: 110,
                top: 0,
                right: 350,
                bottom: 100
            }
        ),
        Some([0.05, 0., 0.95, 0.25])
    );
    assert!(relative(screen, RECT::default()).is_none());
    assert!(timestamp("昨天 9:03"));
    assert!(!timestamp("25:70"));
    assert_eq!(category("mmui::ChatTextItemView"), "text");
}
