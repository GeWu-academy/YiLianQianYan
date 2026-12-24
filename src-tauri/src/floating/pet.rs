//! The pet never owns clicks outside the painted silhouette and visible controls.
//! During fullscreen a reminder borrows the bottom edge without taking focus.
use super::DesktopPetFullscreen;
use std::time::{Duration, Instant};
use tauri::{Manager, Window};
use tokio_util::sync::CancellationToken;
use windows::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{
        CreateRectRgn, DeleteObject, ExtCreateRegion, GetMonitorInfoW, MonitorFromWindow,
        SetWindowRgn, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    },
    UI::WindowsAndMessaging::{
        GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowLongW, GetWindowRect,
        SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WS_EX_TOPMOST,
    },
};

#[derive(Default)]
struct Shape {
    width: u16,
    height: u16,
    // Disjoint scanline spans [y,x_start,x_end), top to bottom.
    runs: Vec<[u16; 3]>,
}
impl Shape {
    fn validate(&self) -> bool {
        let mut last = None;
        self.width != 0
            && self.height != 0
            && self.runs.len() <= 32768
            && self.runs.iter().all(|&[y, left, right]| {
                let sorted = last.is_none_or(|(row, end)| y > row || (y == row && left >= end));
                last = Some((y, right));
                sorted && y < self.height && left < right && right <= self.width
            })
    }
    fn region_data(&self, w: i32, h: i32, clip: i32) -> Vec<i32> {
        // RGNDATAHEADER followed by tightly packed Win32 RECTs.
        let mut data = Vec::with_capacity(8 + self.runs.len() * 4);
        data.extend_from_slice(&[32, 1, 0, 0, w, h, 0, 0]);
        let scale = |a: u16, total: i32, span: u16| {
            ((a as f64 * total as f64 / span as f64).round()) as i32
        };
        for &[y, x, end] in &self.runs {
            let top = scale(y, h, self.height);
            if top >= clip {
                break;
            }
            let bottom = scale(y + 1, h, self.height).min(clip);
            let left = scale(x, w, self.width);
            let right = scale(end, w, self.width);
            if bottom <= top || left >= right {
                continue;
            }
            data[4] = data[4].min(left);
            data[5] = data[5].min(top);
            data[6] = data[6].max(right);
            data[7] = bottom;
            data.extend_from_slice(&[left, top, right, bottom]);
        }
        data[2] = (data.len() as i32 - 8) / 4;
        data[3] = data[2] * 16;
        data
    }
    unsafe fn apply(&self, hwnd: HWND, clip: Option<i32>) -> Result<(), String> {
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).map_err(|e| e.to_string())?;
        let height = rect.bottom - rect.top;
        let data = self.region_data(rect.right - rect.left, height, clip.unwrap_or(height));
        let region = if data[2] == 0 {
            CreateRectRgn(0, 0, 0, 0)
        } else {
            ExtCreateRegion(None, (data.len() * 4) as u32, data.as_ptr().cast())
        };
        if region.is_invalid() {
            return Err("无法生成桌宠轮廓".to_string());
        }
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return Err("无法设置桌宠轮廓".to_string());
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct Anchor {
    home: RECT,
    screen: RECT,
    edge: i32,
    topmost: bool,
}
impl Anchor {
    unsafe fn capture(hwnd: HWND) -> Result<Self, String> {
        let mut monitor = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(
            MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
            &mut monitor,
        )
        .as_bool()
        {
            return Err("无法读取桌宠所在屏幕".to_string());
        }
        let mut home = RECT::default();
        GetWindowRect(hwnd, &mut home).map_err(|e| e.to_string())?;
        // A fullscreen player may have hidden the taskbar even though
        // rcWork still excludes it. Only raise the origin for a real bar.
        use windows::Win32::{
            Foundation::POINT,
            UI::WindowsAndMessaging::{GetAncestor, GetClassNameW, WindowFromPoint, GA_ROOT},
        };
        let hit = WindowFromPoint(POINT {
            x: monitor.rcMonitor.right - 35,
            y: monitor.rcMonitor.bottom - 3,
        });
        let mut class = [0u16; 72];
        let count = GetClassNameW(GetAncestor(hit, GA_ROOT), &mut class);
        let bar = matches!(
            String::from_utf16_lossy(&class[..count as usize]).as_str(),
            "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        );
        Ok(Self {
            home,
            screen: monitor.rcMonitor,
            edge: if bar {
                monitor.rcWork.bottom
            } else {
                monitor.rcMonitor.bottom
            },
            topmost: GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0,
        })
    }
    unsafe fn still_fullscreen(self, hwnd: HWND) -> bool {
        let current = GetForegroundWindow();
        if current.is_invalid() || [hwnd, GetDesktopWindow(), GetShellWindow()].contains(&current) {
            return false;
        }
        let mut rect = RECT::default();
        GetWindowRect(current, &mut rect).is_ok()
            && rect.left <= self.screen.left
            && rect.top <= self.screen.top
            && rect.right >= self.screen.right
            && rect.bottom >= self.screen.bottom
    }
}

const SHOW_MS: u128 = 4800;
fn peek_height(elapsed: u128, height: i32) -> i32 {
    let distance = elapsed.min(SHOW_MS.saturating_sub(elapsed));
    let t = (distance as f64 / 440.0).min(1.0);
    let smooth = t * t * (3. - 2. * t);
    (height as f64 * 0.62 * smooth).round() as i32
}
#[derive(Default)]
pub(super) struct PetState {
    watch: Option<CancellationToken>,
    hidden: bool,
    shape: Shape,
    peek: Option<(Anchor, Instant)>,
    clip: Option<i32>,
}
impl PetState {
    pub(super) fn home(&self) -> Option<((i32, i32), bool)> {
        self.peek
            .map(|(anchor, _)| ((anchor.home.left, anchor.home.top), anchor.topmost))
    }
    pub(super) fn stop(&mut self) {
        if let Some(token) = self.watch.take() {
            token.cancel();
        }
        *self = Self::default();
    }
    unsafe fn restore(&mut self, hwnd: HWND, hidden: bool) -> Result<(), String> {
        let visible = if hidden {
            SWP_HIDEWINDOW
        } else {
            SWP_SHOWWINDOW
        };
        if let Some((anchor, _)) = self.peek {
            let z = if anchor.topmost {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            SetWindowPos(
                hwnd,
                Some(z),
                anchor.home.left,
                anchor.home.top,
                0,
                0,
                visible | SWP_NOACTIVATE | SWP_NOSIZE,
            )
            .map_err(|e| e.to_string())?;
            self.peek = None;
            self.clip = None;
            self.shape.apply(hwnd, None)?;
        } else if hidden != self.hidden {
            SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                visible | SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER,
            )
            .map_err(|e| e.to_string())?;
        }
        self.hidden = hidden;
        Ok(())
    }
    unsafe fn tick(&mut self, hwnd: HWND) -> Result<bool, String> {
        if let Some((anchor, start)) = self.peek {
            let elapsed = start.elapsed().as_millis();
            let fullscreen = anchor.still_fullscreen(hwnd);
            if !fullscreen || elapsed >= SHOW_MS {
                self.restore(hwnd, fullscreen)?;
                return Ok(false);
            }
            let h = peek_height(elapsed, anchor.home.bottom - anchor.home.top);
            if h > 0 && self.clip != Some(h) {
                // Clip at this monitor's bottom even on vertically stacked monitors.
                self.clip = Some(h);
                self.shape.apply(hwnd, self.clip)?;
                let x = anchor.screen.right - (anchor.home.right - anchor.home.left) - 22;
                SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    x,
                    anchor.edge - h,
                    0,
                    0,
                    SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                )
                .map_err(|e| e.to_string())?;
            }
            return Ok(true);
        }
        self.restore(hwnd, super::foreground_fills_monitor(hwnd))?;
        Ok(false)
    }
}

// Every region and position update is serialized with window lifecycle events.
async fn on_pet<T: Send + 'static>(
    window: Window,
    operation: impl FnOnce(HWND, &mut PetState) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (send, recv) = tokio::sync::oneshot::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let result = (|| {
                let hwnd = target.hwnd().map_err(|e| e.to_string())?;
                let policy = target.state::<DesktopPetFullscreen>();
                let mut state = policy.0.lock().map_err(|e| e.to_string())?;
                operation(hwnd, &mut state)
            })();
            let _ = send.send(result);
        })
        .map_err(|e| e.to_string())?;
    recv.await.map_err(|_| "桌宠窗口已关闭".to_string())?
}

pub(super) fn initialize(hwnd: HWND) -> Result<(), String> {
    unsafe { Shape::default().apply(hwnd, None) }
}

pub(super) async fn configure(window: Window, enabled: bool) -> Result<(), String> {
    let token = CancellationToken::new();
    let lease = token.clone();
    on_pet(window.clone(), move |hwnd, state| unsafe {
        if let Some(old) = state.watch.take() {
            old.cancel();
        }
        state.restore(hwnd, enabled && super::foreground_fills_monitor(hwnd))?;
        if enabled {
            state.watch = Some(lease);
        }
        Ok(())
    })
    .await?;
    if enabled {
        tauri::async_runtime::spawn(async move {
            let mut active = false;
            loop {
                tokio::select! {
                    biased;
                    _ = token.cancelled()=>break,
                    _ = tokio::time::sleep(Duration::from_millis(if active{32}else{180}))=>{}
                }
                let lease = token.clone();
                match on_pet(window.clone(), move |hwnd, state| {
                    if lease.is_cancelled() {
                        return Ok(false);
                    }
                    unsafe { state.tick(hwnd) }
                })
                .await
                {
                    Ok(next) => active = next,
                    Err(_) => break,
                }
            }
        });
    }
    Ok(())
}

pub(super) async fn set_regions(
    window: Window,
    width: u16,
    height: u16,
    runs: Vec<[u16; 3]>,
) -> Result<(), String> {
    let shape = Shape {
        width,
        height,
        runs,
    };
    if !shape.validate() {
        return Err("桌宠轮廓尺寸无效".into());
    }
    on_pet(window, move |hwnd, state| unsafe {
        shape.apply(hwnd, state.clip)?;
        state.shape = shape;
        Ok(())
    })
    .await
}

pub(super) async fn remind(window: Window) -> Result<bool, String> {
    on_pet(window, |hwnd, state| unsafe {
        if state.watch.is_none() || state.peek.is_some() || !super::foreground_fills_monitor(hwnd) {
            return Ok(false);
        }
        // Fullscreen or a foreground immersive app can be eligible. Never
        // interrupt a locked desktop, presentation session or OS quiet time.
        if !matches!(
            windows::Win32::UI::Shell::SHQueryUserNotificationState().map(|s| s.0),
            Ok(2 | 3 | 5 | 7)
        ) {
            return Ok(false);
        }
        let anchor = Anchor::capture(hwnd)?;
        state.restore(hwnd, true)?;
        state.peek = Some((anchor, Instant::now()));
        Ok(true)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn silhouette_preserves_holes_and_dpi_and_only_clips_visible_rows() {
        let shape = Shape {
            width: 5,
            height: 3,
            runs: vec![[0, 1, 4], [1, 0, 1], [1, 3, 5], [2, 1, 3]],
        };
        assert!(shape.validate());
        let raw = shape.region_data(10, 6, 3);
        assert_eq!(&raw[..8], &[32, 1, 3, 48, 0, 0, 10, 3]);
        assert_eq!(&raw[8..], &[2, 0, 8, 2, 0, 2, 2, 3, 6, 2, 10, 3]);
        assert!(!Shape {
            width: 2,
            height: 2,
            runs: vec![[0, 0, 2], [0, 1, 2]]
        }
        .validate());
    }
    #[test]
    fn peek_starts_and_ends_offscreen() {
        assert_eq!(peek_height(0, 110), 0);
        assert_eq!(peek_height(SHOW_MS, 110), 0);
        assert_eq!(peek_height(220, 200), 62);
        assert_eq!(peek_height(SHOW_MS - 220, 200), 62);
        assert_eq!(peek_height(2000, 200), 124);
    }
}
