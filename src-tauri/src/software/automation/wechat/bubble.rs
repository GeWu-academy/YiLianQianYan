//! Some Qt releases expose only a full-width text row. Read three narrow
//! scanlines from this matching row in the verified window, never a desktop
//! screenshot. Only direction/failure booleans leave the adapter.
use super::ledger::Delivery;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::*,
    UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
};

fn inspect(width: i32, scale: f64, pixel: impl Fn(i32, i32) -> u32) -> (bool, Delivery) {
    let dip = |x: i32| (f64::from(x) * scale).round() as i32;
    let mut bands = 0;
    for y in 0..3 {
        let mut green = 0;
        let mut red = 0;
        for d in (0..width / 2).step_by(2) {
            let c = pixel(width - 1 - d, y);
            if d <= dip(38) {
                let left = pixel(d, y);
                let (r, g, b) = (
                    (left & 255) as i32,
                    ((left >> 8) & 255) as i32,
                    ((left >> 16) & 255) as i32,
                );
                if g >= 135 && g - r >= 45 && g - b >= 42 {
                    return (false, Delivery::Clear);
                }
            }
            if c == u32::MAX {
                return (false, Delivery::Pending);
            }
            let (r, g, b) = (
                (c & 255) as i32,
                ((c >> 8) & 255) as i32,
                ((c >> 16) & 255) as i32,
            );
            if d <= dip(38) && g >= 135 && g - r >= 45 && g - b >= 42 && (r - b).abs() < 65 {
                green += 1
            }
            if r > 180 && r - g > 85 && r - b > 65 {
                red += 1
            }
        }
        if red >= 2 {
            return (false, Delivery::Failed);
        }
        if green >= dip(5).max(3) {
            bands += 1
        }
    }
    (bands >= 2, Delivery::Clear)
}

pub(super) unsafe fn direction(hwnd: HWND, list: RECT, row: RECT) -> (bool, Delivery) {
    let unknown = (false, Delivery::Clear);
    let scale = f64::from(GetDpiForWindow(hwnd)) / 96.;
    let pad = (71. * scale).round() as i32;
    let width = list.right - list.left - 2 * pad;
    let height = row.bottom - row.top;
    if scale <= 0.
        || !(72..=8192).contains(&width)
        || height < 15
        || row.top < list.top
        || row.bottom > list.bottom
        || row.left > list.left + pad
        || row.right < list.right - pad
        || GetForegroundWindow() != hwnd
    {
        return unknown;
    }
    let mut origin = POINT {
        x: list.left + pad,
        y: row.top,
    };
    for x in [
        list.right - pad - 1,
        list.right - pad - width / 4,
        list.right - pad - width / 2,
    ] {
        if GetAncestor(
            WindowFromPoint(POINT {
                x,
                y: row.top + height / 2,
            }),
            GA_ROOT,
        ) != hwnd
        {
            return unknown;
        }
    }
    if !ScreenToClient(hwnd, &mut origin).as_bool() {
        return unknown;
    }
    let dc = GetDC(Some(hwnd));
    if dc.is_invalid() {
        return unknown;
    }
    let mem = CreateCompatibleDC(Some(dc));
    let bitmap = CreateCompatibleBitmap(dc, width, 3);
    let mut result = unknown;
    if !mem.is_invalid() && !bitmap.is_invalid() {
        let old = SelectObject(mem, bitmap.into());
        if !old.is_invalid() {
            if (0..3).all(|i| {
                BitBlt(
                    mem,
                    0,
                    i,
                    width,
                    1,
                    Some(dc),
                    origin.x,
                    origin.y + height * (i + 2) / 6,
                    SRCCOPY,
                )
                .is_ok()
            }) {
                result = inspect(width, scale, |x, y| GetPixel(mem, x, y).0);
            }
            SelectObject(mem, old);
        }
    }
    if !bitmap.is_invalid() {
        let _ = DeleteObject(bitmap.into());
    }
    if !mem.is_invalid() {
        let _ = DeleteDC(mem);
    }
    ReleaseDC(Some(hwnd), dc);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn right_aligned_green_only_never_confirms_left_or_error() {
        for scale in [1., 1.25, 1.5, 2.] {
            let width = (560. * scale) as i32;
            let bubble = |x| {
                if x > width - (42. * scale) as i32 {
                    0x80f598
                } else {
                    0xffffff
                }
            };
            assert_eq!(
                inspect(width, scale, |x, _| bubble(x)),
                (true, Delivery::Clear)
            );
            assert!(!inspect(width, scale, |x, _| bubble(width - x)).0);
            assert_eq!(
                inspect(
                    width,
                    scale,
                    |x, _| if x > width / 2 && x < width / 2 + 10 {
                        0x2929ef
                    } else {
                        bubble(x)
                    }
                )
                .1,
                Delivery::Failed
            );
            assert!(!inspect(width, scale, |_, _| u32::MAX).0);
        }
    }
}
