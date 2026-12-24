//! Downsample only the wallpaper selected by Windows, never screen contents.
use std::path::PathBuf;
use windows::Win32::UI::{
    Shell::{
        DESKTOP_WALLPAPER_POSITION, DWPOS_CENTER, DWPOS_FILL, DWPOS_FIT, DWPOS_STRETCH, DWPOS_TILE,
    },
    WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER},
};

const COLS: usize = 120;
const ROWS: usize = 68;
const UNAVAILABLE: &str = "当前壁纸使用基础玻璃";

fn default_source() -> Result<PathBuf, String> {
    let mut path = [0u16; 1024];
    unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            path.len() as u32,
            Some(path.as_mut_ptr().cast()),
            Default::default(),
        )
    }
    .map_err(|_| UNAVAILABLE)?;
    let end = path.iter().position(|c| *c == 0).ok_or(UNAVAILABLE)?;
    Ok(String::from_utf16_lossy(&path[..end]).into())
}

// Sample four subpixels per axis to soften image details and avoid aliasing.
// For non-fill layouts the edge colour extends into any letterbox margin.
fn palette(
    image: &image::RgbImage,
    area: [f64; 4],
    monitor: [f64; 2],
    mode: DESKTOP_WALLPAPER_POSITION,
) -> Vec<u8> {
    let [x, y, width, height] = area;
    let [mw, mh] = monitor;
    let (iw, ih) = (image.width() as f64, image.height() as f64);
    let ratio = if mode == DWPOS_FIT {
        (mw / iw).min(mh / ih)
    } else {
        (mw / iw).max(mh / ih)
    };
    let (w, h) = match mode {
        DWPOS_STRETCH => (mw, mh),
        DWPOS_CENTER | DWPOS_TILE => (iw, ih),
        _ => (iw * ratio, ih * ratio),
    };
    let axis = |value: f64, span: f64, rendered: f64, pixels: f64| {
        let unit = if mode == DWPOS_TILE {
            value.rem_euclid(rendered) / rendered
        } else {
            (value - (span - rendered) / 2.) / rendered
        };
        (unit * pixels).clamp(0., pixels - 1.) as u32
    };
    let mut colors = Vec::with_capacity(COLS * ROWS * 3);
    for row in 0..ROWS {
        for col in 0..COLS {
            let mut sum = [0u32; 3];
            for sy in 0..4 {
                let py = axis(
                    y + (row * 8 + sy * 2 + 1) as f64 * height / (ROWS * 8) as f64,
                    mh,
                    h,
                    ih,
                );
                for sx in 0..4 {
                    let px = axis(
                        x + (col * 8 + sx * 2 + 1) as f64 * width / (COLS * 8) as f64,
                        mw,
                        w,
                        iw,
                    );
                    for (value, channel) in sum.iter_mut().zip(image.get_pixel(px, py).0) {
                        *value += u32::from(channel);
                    }
                }
            }
            colors.extend(sum.map(|value| (value / 16) as u8));
        }
    }
    colors
}

#[tauri::command]
pub(crate) async fn desktop_workbench_glass(
    view: tauri::Webview,
) -> Result<tauri::ipc::Response, String> {
    if view.label() != super::LABEL {
        return Err("仅供桌面组件使用".into());
    }
    super::trusted(&view)?;
    let window = view.window();
    let pos = window.inner_position().map_err(super::strerr)?;
    let size = window.inner_size().map_err(super::strerr)?;
    let screen = window
        .current_monitor()
        .map_err(super::strerr)?
        .ok_or(UNAVAILABLE)?;
    let area = [
        (pos.x - screen.position().x) as f64,
        (pos.y - screen.position().y) as f64,
        size.width as f64,
        size.height as f64,
    ];
    let monitor = [screen.size().width as f64, screen.size().height as f64];
    let center = (
        pos.x + size.width as i32 / 2,
        pos.y + size.height as i32 / 2,
    );
    let source = crate::desktop_wallpaper::glass_source(view, center)
        .await
        .ok();
    let colors=tauri::async_runtime::spawn_blocking(move|| -> Result<_,String>{
        let (path,mode)=match source {
            Some((path,mode)) if !path.as_os_str().is_empty()=>(path,mode),
            _=>(default_source()?,DWPOS_FILL)
        };
        if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_))) {
            return Err(UNAVAILABLE.into());
        }
        let reader=image::ImageReader::open(path).and_then(|r|r.with_guessed_format()).map_err(|_|UNAVAILABLE)?;
        let decoded=reader.decode().map_err(|_|UNAVAILABLE)?.into_rgb8();
        Ok(palette(&decoded,area,monitor,mode))
    }).await.map_err(super::strerr)??;
    Ok(tauri::ipc::Response::new(colors))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn glass_palette_preserves_position_and_clips_to_work_area() {
        let image =
            image::RgbImage::from_fn(2, 2, |x, y| image::Rgb([x as u8 * 100, y as u8 * 100, 5]));
        let colors = palette(&image, [0., 0., 200., 200.], [200., 200.], DWPOS_FILL);
        assert_eq!(colors.len(), COLS * ROWS * 3);
        assert_eq!(&colors[..3], &[0, 0, 5]);
        assert_eq!(&colors[(COLS - 1) * 3..COLS * 3], &[100, 0, 5]);
        assert_eq!(&colors[colors.len() - 3..], &[100, 100, 5]);
        let right = palette(&image, [100., 0., 100., 100.], [200., 200.], DWPOS_STRETCH);
        assert!(right.chunks_exact(3).all(|c| c == [100, 0, 5]));
    }
}
