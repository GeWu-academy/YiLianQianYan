use std::{fs, io::ErrorKind, path::Path};
use tauri::{AppHandle, Manager};

fn clear_marker(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub(super) fn set_enabled(placement: &Path, show: bool) -> Result<(), String> {
    let on = placement.with_extension("enabled");
    let off = placement.with_extension("disabled");
    let (chosen, previous) = if show { (&on, &off) } else { (&off, &on) };
    fs::create_dir_all(chosen.parent().ok_or("桌面组件档案目录不可用")?).map_err(super::strerr)?;
    if !chosen.try_exists().map_err(super::strerr)? {
        fs::write(chosen, b"").map_err(super::strerr)?;
    }
    clear_marker(previous)
}

fn display_preference(placement: &Path, fresh_default: bool) -> Result<bool, String> {
    if placement
        .with_extension("disabled")
        .try_exists()
        .map_err(super::strerr)?
    {
        return Ok(false);
    }
    if placement
        .with_extension("enabled")
        .try_exists()
        .map_err(super::strerr)?
    {
        return Ok(true);
    }
    // Before the explicit off marker, closing an existing board removed its on marker.
    Ok(fresh_default && !placement.try_exists().map_err(super::strerr)?)
}

pub(super) fn enabled(placement: &Path) -> Result<bool, String> {
    display_preference(placement, cfg!(windows))
}

pub(crate) async fn has_host(app: &AppHandle) -> bool {
    #[cfg(windows)]
    {
        super::shell::parent(app).await.ok().flatten().is_some()
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        false
    }
}

pub(crate) async fn restore(app: &AppHandle) -> Result<bool, String> {
    let scope = super::bridge::scope(app).await?;
    let file = super::file(app, &scope)?;
    if !enabled(&file)? {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        // Allow Explorer to finish initializing after Windows sign-in.
        for _ in 0..30 {
            if !enabled(&file)? {
                return Ok(false);
            }
            if super::shell::parent(app).await?.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    }
    super::set_open_restored(app).await?;
    Ok(app.get_webview_window(super::LABEL).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fresh_windows_profile_shows_widgets_and_explicit_choices_survive_reopen() {
        let root = std::env::temp_dir().join(format!(
            "yilian-widget-prefs-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let layout = root.join("first.json");
        assert!(display_preference(&layout, true).unwrap());
        assert!(!display_preference(&layout, false).unwrap());
        fs::write(&layout, b"{}").unwrap();
        assert!(!display_preference(&layout, true).unwrap());
        fs::write(layout.with_extension("enabled"), b"").unwrap();
        assert!(display_preference(&layout, true).unwrap());
        set_enabled(&layout, false).unwrap();
        assert!(!display_preference(&layout, true).unwrap());
        assert!(!layout.with_extension("enabled").exists());
        set_enabled(&layout, true).unwrap();
        assert!(display_preference(&layout, true).unwrap());
        assert!(!layout.with_extension("disabled").exists());
        let other = root.join("second.json");
        assert!(display_preference(&other, true).unwrap());
        set_enabled(&other, false).unwrap();
        assert!(!display_preference(&other, true).unwrap());
        assert_eq!(fs::read(&layout).unwrap(), b"{}");
        fs::remove_dir_all(root).unwrap();
    }
}
