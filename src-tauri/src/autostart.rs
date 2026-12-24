//! Per-user Windows login preference. Only the desktop client chooses the executable.
use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::ERROR_FILE_NOT_FOUND,
        System::Registry::{
            RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ,
            RRF_RT_REG_SZ,
        },
    },
};

const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
// Tauri's NSIS uninstaller removes the Run value named after productName.
const NAME: PCWSTR = w!("忆涟千言");
const MAX_COMMAND: usize = 260;

fn command(exe: &Path) -> Vec<u16> {
    let mut value = vec![b'"' as u16];
    value.extend(exe.as_os_str().encode_wide());
    value.extend("\" --autostart\0".encode_utf16());
    value
}

fn registered(key: PCWSTR, expected: &[u16]) -> Result<bool, String> {
    let mut data = [0u16; MAX_COMMAND + 1];
    let mut bytes = std::mem::size_of_val(&data) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            NAME,
            RRF_RT_REG_SZ,
            None,
            Some(data.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if result == ERROR_FILE_NOT_FOUND {
        return Ok(false);
    }
    result
        .ok()
        .map_err(|e| format!("无法读取 Windows 启动项，{e}"))?;
    Ok(&data[..bytes as usize / 2] == expected)
}

fn preference(key: PCWSTR, exe: &Path, enabled: Option<bool>) -> Result<bool, String> {
    let value = command(exe);
    let current = registered(key, &value)?;
    let Some(enabled) = enabled else {
        return Ok(current);
    };
    if enabled == current {
        return Ok(current);
    }
    if enabled {
        if value.len() > MAX_COMMAND + 1 {
            return Err("启动路径过长，请将忆涟千言安装到较短的路径。".into());
        }
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key,
                NAME,
                REG_SZ.0,
                Some(value.as_ptr().cast()),
                std::mem::size_of_val(value.as_slice()) as u32,
            )
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, NAME) }
    }
    .ok()
    .map_err(|e| format!("无法修改 Windows 启动项，{e}"))?;
    let actual = registered(key, &value)?;
    if actual != enabled {
        return Err("Windows 启动项未按预期更新，请重新读取。".into());
    }
    Ok(actual)
}

#[tauri::command]
pub(crate) fn desktop_autostart(
    view: tauri::Webview,
    enabled: Option<bool>,
) -> Result<bool, String> {
    if view.label() == "main" {
        crate::browser::trusted_app_origin(&view)?;
    } else {
        crate::desktop_windows::trusted_module(&view, "settings")?;
    }
    let exe = std::env::current_exe().map_err(|e| format!("无法获取客户端路径，{e}"))?;
    preference(RUN, &exe, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{core::HSTRING, Win32::System::Registry::RegDeleteKeyW};

    #[test]
    fn login_command_quotes_unicode_path_and_matches_installer_name() {
        let exe = Path::new(r"C:\示例 用户\忆涟千言\yi-lian-qian-yan.exe");
        let value = command(exe);
        assert_eq!(
            String::from_utf16(&value).unwrap(),
            "\"C:\\示例 用户\\忆涟千言\\yi-lian-qian-yan.exe\" --autostart\0"
        );
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["productName"], unsafe { NAME.to_string().unwrap() });
    }

    #[test]
    fn isolated_registry_roundtrip_does_not_disable_another_copy() {
        let path = HSTRING::from(format!(
            r"Software\YiLianStartupTest-{}",
            uuid::Uuid::new_v4()
        ));
        let key = PCWSTR(path.as_ptr());
        let exe = Path::new(r"C:\安装 目录\yi-lian-qian-yan.exe");
        let other = Path::new(r"D:\其他版本\yi-lian-qian-yan.exe");
        assert!(!preference(key, exe, None).unwrap());
        assert!(preference(key, exe, Some(true)).unwrap());
        assert!(preference(key, exe, None).unwrap());
        assert!(!preference(key, other, Some(false)).unwrap());
        assert!(preference(key, exe, None).unwrap());
        assert!(!preference(key, exe, Some(false)).unwrap());
        assert!(!preference(key, exe, None).unwrap());
        unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, key) }
            .ok()
            .unwrap();
    }
}
