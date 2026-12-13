//! Read the icons of the Explorer view behind this monitor. The original
//! ListView stays intact. Never accept a file name or shell verb from the UI.
use super::{active_desktop_view, name, stringify, Apartment, Pidl};
use crate::workbench::{shortcuts, strerr, trusted, LABEL};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::Path,
    sync::{LazyLock, Mutex},
};
use windows::{
    core::{w, Interface, PCWSTR},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::{
            ClientToScreen, MonitorFromPoint, MonitorFromWindow, MONITOR_DEFAULTTONEAREST,
        },
        UI::{
            Shell::{
                IFolderView, ILCombine, IPersistFolder2, ShellExecuteExW, SEE_MASK_IDLIST,
                SHELLEXECUTEINFOW, SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_FILESYSPATH,
                SIGDN_NORMALDISPLAY, SVGIO_ALLVIEW,
            },
            WindowsAndMessaging::{
                FindWindowExW, GetAncestor, GetWindowRect, GA_PARENT, SW_SHOWNORMAL,
            },
        },
    },
};

static ART: LazyLock<Mutex<HashMap<String, Vec<u8>>>> = LazyLock::new(Default::default);

#[derive(Serialize)]
pub(crate) struct Item {
    id: String,
    title: String,
    status: &'static str,
    steam: bool,
}

pub(crate) fn art(id: &str) -> Result<Vec<u8>, String> {
    ART.lock()
        .map_err(strerr)?
        .get(id)
        .cloned()
        .ok_or_else(|| "桌面图标不可用".into())
}

pub(crate) fn open(id: &str) -> Result<(), String> {
    scan(None, Some(id)).map(|_| ())
}

#[tauri::command]
pub(crate) async fn desktop_surface_icons(view: tauri::Webview) -> Result<Vec<Item>, String> {
    if view.label() != LABEL {
        return Err("请从桌面操作".into());
    }
    trusted(&view)?;
    let board = view.window().hwnd().map_err(strerr)?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || scan(Some(board), None))
        .await
        .map_err(strerr)?
}

fn scan(board: Option<usize>, launch: Option<&str>) -> Result<Vec<Item>, String> {
    let _com = Apartment::initialize()?;
    unsafe {
        let (shell, hwnd, _, _) = active_desktop_view()?;
        let monitor = if let Some(board) = board {
            let board = HWND(board as _);
            let host = GetAncestor(board, GA_PARENT);
            let mut area = RECT::default();
            GetWindowRect(board, &mut area).map_err(stringify)?;
            if host.is_invalid()
                || FindWindowExW(Some(host), None, w!("SHELLDLL_DefView"), PCWSTR::null()).ok()
                    != Some(hwnd)
            {
                return Err("等待系统桌面就绪".into());
            }
            Some(MonitorFromWindow(board, MONITOR_DEFAULTTONEAREST))
        } else {
            None
        };
        let folder: IFolderView = shell.cast().map_err(stringify)?;
        let owner: IPersistFolder2 = folder.GetFolder().map_err(stringify)?;
        let parent = Pidl(owner.GetCurFolder().map_err(stringify)?);
        let count = folder.ItemCount(SVGIO_ALLVIEW).map_err(stringify)?;
        if parent.0.is_null() || !(0..=2048).contains(&count) {
            return Err("无法读取桌面项目".into());
        }
        let links = shortcuts::catalog(true)
            .into_iter()
            .map(|(entry, path)| (path.to_string_lossy().to_lowercase(), (entry, path)))
            .collect::<HashMap<_, _>>();
        let mut result = Vec::new();
        let mut art = HashMap::new();
        let mut origin = POINT::default();
        ClientToScreen(hwnd, &mut origin).ok().map_err(stringify)?;
        for index in 0..count {
            let child = Pidl(folder.Item(index).map_err(stringify)?);
            if child.0.is_null() {
                return Err("桌面项目正在变化".into());
            }
            if let Some(monitor) = monitor {
                let pos = folder.GetItemPosition(child.0).map_err(stringify)?;
                let screen = POINT {
                    x: origin.x + pos.x,
                    y: origin.y + pos.y,
                };
                if MonitorFromPoint(screen, MONITOR_DEFAULTTONEAREST) != monitor {
                    continue;
                }
            }
            let pidl = Pidl(ILCombine(Some(parent.0), Some(child.0)));
            if pidl.0.is_null() {
                return Err("桌面项目正在变化".into());
            }
            let parse = name(&pidl, SIGDN_DESKTOPABSOLUTEPARSING)?;
            let id = shortcuts::shortcut_id(4, Path::new(&parse));
            if let Some(requested) = launch {
                if id == requested {
                    let mut operation = SHELLEXECUTEINFOW {
                        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
                        fMask: SEE_MASK_IDLIST,
                        lpIDList: pidl.0.cast(),
                        nShow: SW_SHOWNORMAL.0,
                        ..Default::default()
                    };
                    ShellExecuteExW(&mut operation).map_err(stringify)?;
                    return Ok(Vec::new());
                }
                continue;
            }
            if let Some((entry, path)) = name(&pidl, SIGDN_FILESYSPATH)
                .ok()
                .and_then(|p| links.get(&p.to_lowercase()))
            {
                result.push(Item {
                    id: entry.id.clone(),
                    title: entry.title.clone(),
                    status: entry.status,
                    steam: shortcuts::steam_app_id(path).is_some(),
                });
            } else {
                if let Some(icon) = shortcuts::base_shell_icon(PCWSTR(pidl.0.cast()), true) {
                    if let Ok(bytes) = shortcuts::encode_icon(icon) {
                        art.insert(id.clone(), bytes);
                    }
                }
                result.push(Item {
                    id,
                    title: name(&pidl, SIGDN_NORMALDISPLAY)?,
                    status: "桌面项目",
                    steam: false,
                });
            }
        }
        if launch.is_some() {
            return Err("该桌面项目已移动或删除".into());
        }
        *ART.lock().map_err(strerr)? = art;
        Ok(result)
    }
}
