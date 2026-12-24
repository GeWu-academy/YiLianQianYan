use image::{codecs::png::PngEncoder, ExtendedColorType, ImageEncoder};
use serde::Serialize;
use std::{
    fs,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use tauri::Webview;
use windows::{
    core::{w, Interface, GUID, PCWSTR},
    Win32::{
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, BITMAPINFO,
            BITMAPINFOHEADER, DIB_RGB_COLORS,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
        },
        UI::{
            Controls::{IImageList, ImageList_GetIcon, HIMAGELIST, ILD_TRANSPARENT},
            Shell::{
                ExtractIconExW, FOLDERID_CommonPrograms, FOLDERID_Desktop, FOLDERID_Programs,
                FOLDERID_PublicDesktop, IShellLinkW, SHGetFileInfoW, SHGetImageList,
                SHGetKnownFolderPath, ShellExecuteW, ShellLink, KF_FLAG_DEFAULT, SHFILEINFOW,
                SHGFI_SYSICONINDEX, SHIL_EXTRALARGE, SLGP_RAWPATH,
            },
            WindowsAndMessaging::{DestroyIcon, DrawIconEx, DI_NORMAL, HICON, SW_SHOWNORMAL},
        },
    },
};

mod drop_paths;
mod playtime;
mod steam;
pub(super) use steam::steam_app_id;

#[derive(Serialize)]
pub(crate) struct Shortcut {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    playtime: Option<playtime::Playtime>,
}

fn known_folder(id: &GUID) -> Option<PathBuf> {
    unsafe {
        let location = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = location.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(location.0.cast()));
        path
    }
}

pub(super) fn shortcut_id(source: u8, relative: &Path) -> String {
    // Stable across localized or redirected known-folder roots.
    let hash = relative
        .as_os_str()
        .encode_wide()
        .fold(0xcbf29ce484222325u64, |hash, unit| {
            (hash ^ u64::from(unit)).wrapping_mul(0x100000001b3)
        });
    format!("{source}-{hash:016x}")
}

fn collect(
    root: &Path,
    folder: &Path,
    source: u8,
    label: &'static str,
    depth: usize,
    out: &mut Vec<(Shortcut, PathBuf)>,
) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() && depth > 0 {
            collect(root, &path, source, label, depth - 1, out);
        } else if file_type.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("lnk") || ext.eq_ignore_ascii_case("url")
                })
        {
            let relative = path.strip_prefix(root).expect("entry within known folder");
            let title = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            out.push((
                Shortcut {
                    playtime: None,
                    id: shortcut_id(source, relative),
                    title,
                    status: label,
                },
                path,
            ));
        }
    }
}

pub(super) fn catalog(desktop_only: bool) -> Vec<(Shortcut, PathBuf)> {
    let mut entries = Vec::new();
    if let Some(fixture) = crate::browser::fixture_root() {
        let root = fixture.join("shortcuts");
        collect(&root, &root, 0, "桌面", 0, &mut entries);
        return entries;
    }
    for (index, folder, label, depth) in [
        (0, FOLDERID_Desktop, "桌面", 0),
        (1, FOLDERID_PublicDesktop, "公共桌面", 0),
        (2, FOLDERID_Programs, "开始菜单", 8),
        (3, FOLDERID_CommonPrograms, "公共开始菜单", 8),
    ] {
        if desktop_only && index > 1 {
            continue;
        }
        if let Some(root) = known_folder(&folder) {
            collect(&root, &root, index, label, depth, &mut entries);
        }
    }
    entries.sort_by(|a, b| {
        a.0.title
            .to_lowercase()
            .cmp(&b.0.title.to_lowercase())
            .then(a.0.id.cmp(&b.0.id))
    });
    entries
}

/// Inspect known local links without starting their target or passing link arguments.
pub(crate) fn registration_links() -> Result<Vec<(String, String)>, String> {
    let _apartment = Apartment::open()?;
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (shortcut, path) in catalog(false) {
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
        {
            continue;
        }
        let Ok(link) =
            (unsafe { CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER) })
        else {
            continue;
        };
        let Ok(file) = link.cast::<IPersistFile>() else {
            continue;
        };
        let mut buf = [0u16; 4096];
        unsafe {
            if file.Load(PCWSTR(wide(&path).as_ptr()), STGM_READ).is_err()
                || link
                    .GetPath(&mut buf, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
                    .is_err()
            {
                continue;
            }
        }
        let end = buf.iter().position(|v| *v == 0).unwrap_or(buf.len());
        let Ok(exe) = String::from_utf16(&buf[..end]) else {
            continue;
        };
        let path = Path::new(&exe);
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
            || !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
            || !seen.insert(exe.to_lowercase())
            || !path.is_file()
        {
            continue;
        }
        result.push((shortcut.title, exe));
    }
    Ok(result)
}

pub(super) fn target(id: &str) -> Result<PathBuf, String> {
    catalog(false)
        .into_iter()
        .find(|(shortcut, _)| shortcut.id == id)
        .map(|(_, path)| path)
        .ok_or_else(|| "快捷方式已移动或删除，请在编辑布局中重新选择".into())
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

struct Apartment;
impl Apartment {
    fn open() -> Result<Self, String> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(super::strerr)?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

unsafe fn linked_icon(path: PCWSTR) -> Option<HICON> {
    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
    link.cast::<IPersistFile>()
        .ok()?
        .Load(path, STGM_READ)
        .ok()?;
    let mut location = [0u16; 1024];
    let mut index = 0;
    if link.GetIconLocation(&mut location, &mut index).is_err() || location[0] == 0 {
        index = 0;
        link.GetPath(&mut location, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
            .ok()?;
    }
    let mut icon = HICON::default();
    (ExtractIconExW(PCWSTR(location.as_ptr()), index, Some(&mut icon), None, 1) == 1
        && !icon.is_invalid())
    .then_some(icon)
}

pub(super) unsafe fn base_shell_icon(path: PCWSTR, pidl: bool) -> Option<HICON> {
    let mut info = SHFILEINFOW::default();
    let large_list = SHGetFileInfoW(
        path,
        Default::default(),
        Some(&mut info),
        size_of::<SHFILEINFOW>() as u32,
        if pidl {
            SHGFI_SYSICONINDEX | windows::Win32::UI::Shell::SHGFI_PIDL
        } else {
            SHGFI_SYSICONINDEX
        },
    );
    if large_list == 0 {
        return None;
    }
    // The index describes the Shell handler's artwork (including custom shortcut
    // icons). Draw only that image: no overlay index or link-arrow drawing flag.
    let icon = SHGetImageList::<IImageList>(SHIL_EXTRALARGE as i32)
        .and_then(|list| list.GetIcon(info.iIcon, ILD_TRANSPARENT.0))
        .unwrap_or_else(|_| {
            ImageList_GetIcon(HIMAGELIST(large_list as isize), info.iIcon, ILD_TRANSPARENT)
        });
    (!icon.is_invalid()).then_some(icon)
}

fn icon_png(path: &Path) -> Result<Vec<u8>, String> {
    let _com = Apartment::open()?;
    let registered_exe = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
    let canonical_drive = matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)));
    let path = wide(path);
    unsafe {
        // Software registrations retain a canonical Win32 path. The shell
        // accepts a drive path here, while ExtractIconExW accepts either form.
        let shell_path = if canonical_drive {
            &path[4..]
        } else {
            &path[..]
        };
        let icon = if let Some(base) = base_shell_icon(PCWSTR(shell_path.as_ptr()), false) {
            base
        } else {
            if registered_exe {
                let mut icon = HICON::default();
                if ExtractIconExW(PCWSTR(path.as_ptr()), 0, Some(&mut icon), None, 1) != 1
                    || icon.is_invalid()
                {
                    return Err("无法读取已登记程序的图标".into());
                }
                icon
            } else {
                linked_icon(PCWSTR(path.as_ptr())).ok_or("快捷方式图标不可用")?
            }
        };
        encode_icon(icon)
    }
}

pub(super) unsafe fn encode_icon(icon: HICON) -> Result<Vec<u8>, String> {
    let pixels = render_icon(icon);
    let _ = DestroyIcon(icon);
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(
            &pixels?,
            ICON_SIZE as u32,
            ICON_SIZE as u32,
            ExtendedColorType::Rgba8,
        )
        .map_err(super::strerr)?;
    Ok(png)
}

const ICON_SIZE: i32 = 48;
unsafe fn render_icon(icon: HICON) -> Result<Vec<u8>, String> {
    let descriptor = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: ICON_SIZE,
            biHeight: -ICON_SIZE,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = std::ptr::null_mut();
    let bitmap = CreateDIBSection(None, &descriptor, DIB_RGB_COLORS, &mut bits, None, 0)
        .map_err(super::strerr)?;
    let dc = CreateCompatibleDC(None);
    if dc.is_invalid() {
        let _ = DeleteObject(bitmap.into());
        return Err("无法绘制快捷方式图标".into());
    }
    let old = SelectObject(dc, bitmap.into());
    let result = DrawIconEx(dc, 0, 0, icon, ICON_SIZE, ICON_SIZE, 0, None, DI_NORMAL).map(|()| {
        let mut rgba =
            std::slice::from_raw_parts(bits.cast::<u8>(), (ICON_SIZE * ICON_SIZE * 4) as usize)
                .to_vec();
        let has_alpha = rgba.chunks_exact(4).any(|p| p[3] != 0);
        for pixel in rgba.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            if !has_alpha && pixel[..3] != [0, 0, 0] {
                pixel[3] = 255;
            }
        }
        rgba
    });
    SelectObject(dc, old);
    let _ = DeleteDC(dc);
    let _ = DeleteObject(bitmap.into());
    result.map_err(super::strerr)
}

fn widget(view: &Webview) -> Result<(), String> {
    if view.label() != super::LABEL {
        return Err("快捷方式仅供桌面卡片使用".into());
    }
    super::trusted(view)
}

#[tauri::command]
pub(crate) async fn desktop_shortcuts(view: Webview) -> Result<Vec<Shortcut>, String> {
    widget(&view)?;
    tauri::async_runtime::spawn_blocking(|| {
        let usage = playtime::current_games();
        catalog(false)
            .into_iter()
            .map(|(mut shortcut, path)| {
                if !usage.is_empty()
                    && (shortcut.id.starts_with(['0', '1'])
                        || path
                            .extension()
                            .is_some_and(|s| s.eq_ignore_ascii_case("url")))
                {
                    shortcut.playtime =
                        steam_app_id(&path).and_then(|app| usage.get(&app).copied());
                }
                shortcut
            })
            .collect()
    })
    .await
    .map_err(super::strerr)
}

// Match only enumerated shortcuts. A drop adds a reference, never opens a file.
fn match_drop(paths: &[PathBuf], mut entries: Vec<(Shortcut, PathBuf)>) -> Vec<Shortcut> {
    let mut found = Vec::new();
    for path in paths {
        let index = entries
            .iter()
            .position(|(_, known)| known == path)
            .or_else(|| {
                entries
                    .iter()
                    .position(|(_, known)| drop_paths::matches(known, path))
            });
        if let Some(index) = index {
            found.push(entries.swap_remove(index).0);
        }
    }
    found
}

#[tauri::command]
pub(crate) async fn desktop_shortcuts_from_drop(
    view: Webview,
    paths: Vec<PathBuf>,
) -> Result<Vec<Shortcut>, String> {
    widget(&view)?;
    tauri::async_runtime::spawn_blocking(move || match_drop(&paths, catalog(true)))
        .await
        .map_err(super::strerr)
}

pub(super) fn all_desktop_drops(paths: &[PathBuf]) -> bool {
    !paths.is_empty() && match_drop(paths, catalog(true)).len() == paths.len()
}

#[tauri::command]
pub(crate) async fn desktop_registered_icon(
    view: Webview,
    app: tauri::AppHandle,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    super::trusted(&view)?;
    let executable = super::bridge::registered_executable(&app, &id).await?;
    let png = tauri::async_runtime::spawn_blocking(move || icon_png(&executable))
        .await
        .map_err(super::strerr)??;
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
pub(crate) async fn desktop_shortcut_icon(
    view: Webview,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    widget(&view)?;
    let png = tauri::async_runtime::spawn_blocking(move || {
        if id.starts_with("4-") {
            return super::surface_icons::art(&id);
        }
        icon_png(&target(&id)?)
    })
    .await
    .map_err(super::strerr)??;
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
pub(crate) async fn desktop_steam_cover(
    view: Webview,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    widget(&view)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let path = target(&id)?;
        let app = steam_app_id(&path).ok_or("此快捷方式未关联 Steam 游戏")?;
        steam::portrait(app).ok_or_else(|| "此游戏没有本地竖版封面".to_string())
    })
    .await
    .map_err(super::strerr)??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub(crate) async fn desktop_shortcut_open(
    view: Webview,
    app: tauri::AppHandle,
    scope: String,
    id: String,
) -> Result<(), String> {
    widget(&view)?;
    if super::bridge::scope(&app).await? != scope {
        return Err("当前档案已切换，请重新打开桌面".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _com = Apartment::open()?;
        if id.starts_with("4-") {
            return super::surface_icons::open(&id);
        }
        let path = wide(&target(&id)?);
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(path.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize > 32 {
            Ok(())
        } else {
            Err("Windows 无法打开这个快捷方式，请检查原应用是否仍已安装".into())
        }
    })
    .await
    .map_err(super::strerr)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_artwork_matches_target_and_custom_icon_without_overlay() {
        let _com = Apartment::open().unwrap();
        let folder = std::env::temp_dir().join(format!("yilian-icon-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let target = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        let custom_art = folder.join("art.ico");
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(
                &[32u8, 170, 146, 255].repeat(48 * 48),
                48,
                48,
                ExtendedColorType::Rgba8,
            )
            .unwrap();
        // A single PNG frame in a standard 48 px ICO directory.
        let mut ico = vec![0, 0, 1, 0, 1, 0, 48, 48, 0, 0, 1, 0, 32, 0];
        ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
        ico.extend_from_slice(&22u32.to_le_bytes());
        ico.extend(png);
        fs::write(&custom_art, ico).unwrap();
        let default_link = folder.join("regular.lnk");
        let custom_link = folder.join("custom.lnk");
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(PCWSTR(wide(&target).as_ptr())).unwrap();
            let file = link.cast::<IPersistFile>().unwrap();
            file.Save(PCWSTR(wide(&default_link).as_ptr()), true)
                .unwrap();
            link.SetIconLocation(PCWSTR(wide(&custom_art).as_ptr()), 0)
                .unwrap();
            file.Save(PCWSTR(wide(&custom_link).as_ptr()), true)
                .unwrap();
        }
        let url = folder.join("custom.url");
        let ini = format!("\u{feff}[InternetShortcut]\r\nURL=https://example.invalid/\r\nIconFile={}\r\nIconIndex=0\r\n", custom_art.display());
        fs::write(
            &url,
            ini.encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let expected = icon_png(&custom_art).unwrap();
        let actual = [
            icon_png(&default_link).unwrap(),
            icon_png(&custom_link).unwrap(),
            icon_png(&url).unwrap(),
        ];
        let target = icon_png(&target).unwrap();
        for file in [default_link, custom_link, url, custom_art] {
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir(folder).unwrap();
        assert!(
            actual[0] == target,
            "default shortcut uses the target's unmodified artwork"
        );
        assert!(
            actual[1] == expected && actual[2] == expected,
            "both shortcut formats preserve the whole custom icon"
        );
    }

    #[test]
    fn shortcut_catalog_keeps_only_links_and_separates_source_roots() {
        let folder = std::env::temp_dir().join(format!("yilian-links-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("游戏.url"), b"[InternetShortcut]").unwrap();
        fs::write(folder.join("工具.lnk"), b"fixture").unwrap();
        fs::write(folder.join("其它.exe"), b"fixture").unwrap();
        let mut entries = Vec::new();
        let canonical = folder.canonicalize().unwrap();
        collect(&canonical, &canonical, 0, "桌面", 0, &mut entries);
        assert_eq!(entries.len(), 2);
        assert_ne!(
            shortcut_id(0, Path::new("工具.lnk")),
            shortcut_id(1, Path::new("工具.lnk"))
        );
        let found = match_drop(
            &[
                folder.join("游戏.url"),
                folder.join("工具.lnk"),
                canonical.join("工具.lnk"),
                folder.join("其它.exe"),
                folder.join("elsewhere").join("工具.lnk"),
            ],
            entries,
        );
        assert_eq!(
            found.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(),
            ["游戏", "工具"]
        );
        assert_eq!(fs::read(folder.join("工具.lnk")).unwrap(), b"fixture");
        fs::remove_file(folder.join("其它.exe")).unwrap();
        fs::remove_file(folder.join("游戏.url")).unwrap();
        fs::remove_file(folder.join("工具.lnk")).unwrap();
        fs::remove_dir(folder).unwrap();
    }
}
