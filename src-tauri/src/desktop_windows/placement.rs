use serde::{Deserialize, Serialize};
use std::{error::Error, fs, io::ErrorKind, path::PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow, Window};
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::{
        GetWindowPlacement, IsIconic, SetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWNORMAL,
        WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
    },
};

#[derive(Serialize, Deserialize)]
struct Placement {
    monitor: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn path(app: &AppHandle, module: &str) -> Result<PathBuf> {
    let root = match std::env::var_os("YILIAN_DATA_DIR") {
        Some(path) => PathBuf::from(path),
        None => app.path().app_local_data_dir()?,
    };
    Ok(root.join("window-positions").join(format!("{module}.json")))
}

fn native_placement(hwnd: HWND) -> Result<WINDOWPLACEMENT> {
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    unsafe { GetWindowPlacement(hwnd, &mut placement)? };
    Ok(placement)
}

pub(super) fn save(window: &Window, module: &str) -> Result<()> {
    let hwnd = window.hwnd()?;
    let native = native_placement(hwnd)?;
    let Some(monitor) = window.current_monitor()? else {
        return Ok(());
    };
    let rect = native.rcNormalPosition;
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return Ok(());
    }
    // Normal placement uses workspace coordinates even while maximized or minimized.
    let scale = monitor.scale_factor();
    let saved = Placement {
        monitor: monitor.name().cloned(),
        x: f64::from(rect.left - monitor.position().x) / scale,
        y: f64::from(rect.top - monitor.position().y) / scale,
        width: f64::from(rect.right - rect.left) / scale,
        height: f64::from(rect.bottom - rect.top) / scale,
        maximized: native.showCmd == SW_SHOWMAXIMIZED.0 as u32
            || (unsafe { IsIconic(hwnd) }.as_bool()
                && native.flags.contains(WPF_RESTORETOMAXIMIZED)),
    };
    let file = path(window.app_handle(), module)?;
    fs::create_dir_all(file.parent().unwrap())?;
    let temporary = file.with_extension("tmp");
    fs::write(&temporary, serde_json::to_vec(&saved)?)?;
    fs::rename(temporary, file)?;
    Ok(())
}

// Return a position and length in physical pixels inside the target monitor's work area.
fn fit(offset: f64, length: f64, scale: f64, available: u32) -> (i32, i32) {
    let available = i32::try_from(available).unwrap_or(i32::MAX).max(1);
    let length = ((length * scale).round() as i32).clamp(1, available);
    (
        ((offset * scale).round() as i32).clamp(0, available - length),
        length,
    )
}

pub(super) fn restore(win: &WebviewWindow, module: &str) -> Result<()> {
    let file = path(win.app_handle(), module)?;
    let data = match fs::read(file) {
        Ok(data) => data,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let saved: Placement = serde_json::from_slice(&data)?;
    let monitor = win
        .available_monitors()?
        .into_iter()
        .find(|m| saved.monitor.is_some() && m.name() == saved.monitor.as_ref());
    let Some(monitor) = monitor.or(win.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let (x, width) = fit(
        saved.x,
        saved.width,
        monitor.scale_factor(),
        area.size.width,
    );
    let (y, height) = fit(
        saved.y,
        saved.height,
        monitor.scale_factor(),
        area.size.height,
    );
    let left = monitor.position().x + x;
    let top = monitor.position().y + y;
    let hwnd = win.hwnd()?;
    let mut native = native_placement(hwnd)?;
    native.rcNormalPosition = RECT {
        left,
        top,
        right: left + width,
        bottom: top + height,
    };
    native.showCmd = if saved.maximized {
        SW_SHOWMAXIMIZED
    } else {
        SW_SHOWNORMAL
    }
    .0 as u32;
    unsafe { SetWindowPlacement(hwnd, &native)? };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::fit;

    #[test]
    fn fits_reconnected_display_and_scales_normal_bounds() {
        assert_eq!(fit(80., 640., 1.25, 1440), (100, 800));
        assert_eq!(fit(1600., 900., 1., 1280), (380, 900));
        assert_eq!(fit(-500., 2400., 1., 1024), (0, 1024));
    }
}
