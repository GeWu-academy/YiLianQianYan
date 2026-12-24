//! Local Steam artwork. Only the numeric app ID comes from the shortcut.
use super::{known_folder, wide, Apartment};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf, Prefix},
};
use windows::{
    core::{w, Interface, PCWSTR},
    Win32::{
        System::{
            Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ},
            Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ},
        },
        UI::Shell::{FOLDERID_ProgramFilesX86, IShellLinkW, ShellLink, SLGP_RAWPATH},
    },
};

fn app_number(value: &str) -> Option<u32> {
    value
        .bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| value.parse().ok())
        .flatten()
        .filter(|id| *id > 0)
}

fn url_app_id(input: &str) -> Option<u32> {
    let mut shortcut = false;
    for line in input.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.starts_with('[') {
            shortcut = line.eq_ignore_ascii_case("[InternetShortcut]");
        } else if shortcut {
            let Some((name, value)) = line.split_once('=') else {
                continue;
            };
            if !name.trim().eq_ignore_ascii_case("URL") {
                continue;
            }
            let value = value.trim().to_ascii_lowercase();
            let game = value
                .strip_prefix("steam://rungameid/")
                .or_else(|| value.strip_prefix("steam://run/"))?;
            return app_number(game.trim_end_matches('/'));
        }
    }
    None
}

fn windows_string(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

pub(crate) fn steam_app_id(path: &Path) -> Option<u32> {
    let ext = path.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("url") {
        let mut bytes = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(16 * 1024)
            .read_to_end(&mut bytes)
            .ok()?;
        if let Some(text) = bytes.strip_prefix(&[0xff, 0xfe]) {
            let words: Vec<_> = text
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            return url_app_id(&windows_string(&words));
        }
        return url_app_id(&String::from_utf8_lossy(&bytes));
    }
    if !ext.eq_ignore_ascii_case("lnk") {
        return None;
    }
    // Ask the shell for the stored command, without resolving or running its target.
    let _com = Apartment::open().ok()?;
    let mut target = [0u16; 1024];
    let mut arguments = [0u16; 1024];
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        link.cast::<IPersistFile>()
            .ok()?
            .Load(PCWSTR(wide(path).as_ptr()), STGM_READ)
            .ok()?;
        link.GetPath(&mut target, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
            .ok()?;
        if !Path::new(&windows_string(&target))
            .file_name()?
            .eq_ignore_ascii_case("steam.exe")
        {
            return None;
        }
        link.GetArguments(&mut arguments).ok()?;
    }
    let command = windows_string(&arguments);
    let mut args = command.split_whitespace();
    if !args.next()?.eq_ignore_ascii_case("-applaunch") {
        return None;
    }
    app_number(args.next()?)
}

pub(super) fn steam_path() -> Option<PathBuf> {
    if let Some(root) = crate::browser::fixture_root() {
        return Some(root.join("steam"));
    }
    let mut path = [0u16; 1024];
    let mut size = std::mem::size_of_val(&path) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Valve\\Steam"),
            w!("SteamPath"),
            RRF_RT_REG_SZ,
            None,
            Some(path.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if result.is_ok() {
        let location = PathBuf::from(windows_string(&path));
        if location.is_absolute()
            && matches!(location.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        {
            return Some(location);
        }
    }
    known_folder(&FOLDERID_ProgramFilesX86).map(|folder| folder.join("Steam"))
}

fn read_portrait(cache: &Path, file: &Path) -> Option<Vec<u8>> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let path = file.canonicalize().ok()?;
    if !path.starts_with(cache) {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 <= LIMIT
        && (bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.starts_with(&[0xff, 0xd8, 0xff]))
    {
        Some(bytes)
    } else {
        None
    }
}

fn cached_portrait(cache: &Path, app: u32) -> Option<Vec<u8>> {
    let cache = cache.canonicalize().ok()?;
    let folder = cache.join(app.to_string());
    // Current clients can store localized artwork below a content hash. Older
    // caches have a single directory or put the app ID directly in the filename.
    let mut folders = vec![folder.clone()];
    if let Ok(entries) = fs::read_dir(&folder) {
        for item in entries.flatten() {
            if item.file_type().is_ok_and(|kind| kind.is_dir())
                && item
                    .file_name()
                    .to_str()
                    .is_some_and(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                folders.push(item.path());
            }
        }
    }
    let mut files = Vec::new();
    for parent in folders {
        let Ok(entries) = fs::read_dir(parent) else {
            continue;
        };
        for item in entries.flatten() {
            let name = item.file_name().to_string_lossy().to_ascii_lowercase();
            if name.starts_with("library_600x900")
                && (name.ends_with(".jpg") || name.ends_with(".png"))
            {
                files.push(item.path());
            }
        }
    }
    files.sort_by_cached_key(|file| {
        std::cmp::Reverse(file.metadata().and_then(|meta| meta.modified()).ok())
    });
    for suffix in ["jpg", "png"] {
        files.push(cache.join(format!("{app}_library_600x900.{suffix}")));
    }
    files
        .into_iter()
        .find_map(|file| read_portrait(&cache, &file))
}

pub(super) fn portrait(app: u32) -> Option<Vec<u8>> {
    cached_portrait(&steam_path()?.join("appcache/librarycache"), app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_accepts_only_launch_uris_with_numeric_app_ids() {
        assert_eq!(
            url_app_id("\u{feff}[InternetShortcut]\r\nURL=steam://rungameid/570"),
            Some(570)
        );
        assert_eq!(
            url_app_id("[InternetShortcut]\nurl=steam://run/42/"),
            Some(42)
        );
        for input in [
            "steam://run/0",
            "steam://run/../42",
            "https://example.com/42",
            "steam://rungameid/12?cmd=4",
        ] {
            assert_eq!(
                url_app_id(&format!("[InternetShortcut]\nURL={input}")),
                None
            );
        }
    }

    #[test]
    fn resolves_utf16_shortcuts_and_old_and_nested_cache_layouts() {
        let root = std::env::temp_dir().join(format!("yilian-cover-{}", uuid::Uuid::new_v4()));
        let folder = root.join("42").join("a".repeat(40));
        fs::create_dir_all(&folder).unwrap();
        let url = root.join("游戏.url");
        let encoded: Vec<_> = "\u{feff}[InternetShortcut]\r\nURL=steam://run/42"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        fs::write(&url, encoded).unwrap();
        assert_eq!(steam_app_id(&url), Some(42));
        let jpeg = b"\xff\xd8\xff\xe0cover";
        let png = b"\x89PNG\r\n\x1a\ncover";
        let old = root.join("42_library_600x900.jpg");
        let current = folder.join("library_600x900.png");
        fs::write(&old, jpeg).unwrap();
        assert_eq!(cached_portrait(&root, 42).unwrap(), jpeg);
        fs::write(&current, png).unwrap();
        assert_eq!(cached_portrait(&root, 42).unwrap(), png);
        assert_eq!(cached_portrait(&root, 43), None);
        fs::write(&current, b"not artwork").unwrap();
        assert_eq!(cached_portrait(&root, 42).unwrap(), jpeg);
        fs::remove_file(url).unwrap();
        fs::remove_file(old).unwrap();
        fs::remove_file(current).unwrap();
        fs::remove_dir(folder).unwrap();
        fs::remove_dir(root.join("42")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
