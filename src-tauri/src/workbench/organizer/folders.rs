use super::{error, profile, Organizer};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use windows::{
    core::{w, HRESULT, HSTRING, PCWSTR},
    Win32::{
        Foundation::{HANDLE, HWND},
        Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_OFFLINE,
            FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        },
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        UI::{
            Shell::{
                FileOpenDialog, IFileOpenDialog, ShellExecuteW, FOS_FILEMUSTEXIST,
                FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};
use yilian_backend::desktop_organizer::Reference;

pub(super) fn identity(path: &Path) -> Result<String, &'static str> {
    if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || !path.is_absolute()
    {
        return Err("unsupported");
    }
    let meta = fs::symlink_metadata(path).map_err(|err| match err.kind() {
        std::io::ErrorKind::NotFound => "missing",
        std::io::ErrorKind::PermissionDenied => "permission_denied",
        _ => "unresolved",
    })?;
    let flags = meta.file_attributes();
    if flags & (FILE_ATTRIBUTE_OFFLINE.0 | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0) != 0 {
        return Err("offline_placeholder");
    }
    if flags & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err("unresolved");
    }
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(|_| "permission_denied")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe {
        GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info)
            .map_err(|_| "unresolved")?;
    }
    Ok(format!(
        "{:08x}-{:08x}{:08x}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

#[derive(Default)]
pub(crate) struct DropState(Mutex<Option<DropTarget>>);
struct DropTarget {
    window: String,
    profile: String,
    folder: String,
    paths: Vec<PathBuf>,
}

pub(crate) fn stage_drop(window: &tauri::Window, paths: &[PathBuf]) {
    if let Ok(mut slot) = window.state::<Organizer>().drop.0.lock() {
        if let Some(target) = slot
            .as_mut()
            .filter(|target| target.window == window.label())
        {
            target.paths = paths.iter().take(64).cloned().collect();
        }
    }
}

pub(crate) fn drop_armed(window: &tauri::Window) -> bool {
    window
        .state::<Organizer>()
        .drop
        .0
        .lock()
        .is_ok_and(|target| target.as_ref().is_some_and(|t| t.window == window.label()))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum FolderAction {
    Features,
    ProductTargets,
    AttachProduct {
        folder: String,
        target_kind: String,
        id: String,
    },
    ResolveProduct {
        folder: String,
        id: String,
        scope: String,
    },
    Create {
        title: String,
    },
    Delete {
        folder: String,
    },
    List {
        folder: String,
    },
    Pick {
        folder: String,
        directory: bool,
        replace: Option<String>,
    },
    Remove {
        folder: String,
        id: String,
    },
    Sort {
        folder: String,
        ids: Vec<String>,
    },
    Open {
        folder: String,
        id: String,
    },
    ArmDrop {
        folder: String,
    },
    DisarmDrop,
    AddDropped {
        folder: String,
    },
}

#[derive(Serialize)]
struct ReferenceInfo {
    id: String,
    title: String,
    status: &'static str,
    kind: String,
}

fn status(reference: &Reference) -> &'static str {
    match identity(Path::new(&reference.path)) {
        Ok(found) if found == reference.identity => "available",
        Ok(_) => "replaced",
        Err(value) => value,
    }
}

fn reference(path: &Path) -> Result<Reference, String> {
    let identity = identity(path).map_err(|_| "只支持当前可访问的本地文件和文件夹。")?;
    let title = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("此文件名称不可用。")?
        .to_owned();
    Ok(Reference {
        id: uuid::Uuid::new_v4().to_string(),
        title,
        path: path.to_string_lossy().into_owned(),
        identity,
        kind: "local".into(),
    })
}

async fn pick(view: &Webview, directory: bool) -> Result<Option<String>, String> {
    let window = view.window();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    view.app_handle()
        .run_on_main_thread(move || {
            let result = window
                .hwnd()
                .map_err(error)
                .and_then(|hwnd| select(hwnd, directory));
            let _ = sender.send(result);
        })
        .map_err(error)?;
    receiver.await.map_err(error)?
}

fn select(hwnd: HWND, directory: bool) -> Result<Option<String>, String> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(error)?;
        dialog
            .SetOptions(
                FOS_FORCEFILESYSTEM
                    | FOS_PATHMUSTEXIST
                    | if directory {
                        FOS_PICKFOLDERS
                    } else {
                        FOS_FILEMUSTEXIST
                    },
            )
            .map_err(error)?;
        dialog
            .SetTitle(&HSTRING::from("选择要加入桌面格子的本地引用"))
            .map_err(error)?;
        match dialog.Show(Some(hwnd)) {
            Err(e) if e.code() == HRESULT::from_win32(1223) => return Ok(None),
            result => result.map_err(error)?,
        }
        let path = dialog
            .GetResult()
            .and_then(|it| it.GetDisplayName(SIGDN_FILESYSPATH))
            .map_err(error)?;
        Ok(Some(webview2_com::take_pwstr(path)))
    }
}

#[tauri::command]
pub(crate) async fn desktop_virtual_folder(
    view: Webview,
    app: AppHandle,
    state: State<'_, Organizer>,
    action: FolderAction,
) -> Result<serde_json::Value, String> {
    super::super::trusted(&view)?;
    let owner = profile(&app).await?;
    let (store, active) = (&owner.store, &owner.active);
    use FolderAction::*;
    let result = match action {
        Features => serde_json::json!({"drop":drop_enabled()}),
        ProductTargets => {
            serde_json::to_value(store.product_targets(active).map_err(error)?).map_err(error)?
        }
        AttachProduct {
            folder,
            target_kind,
            id,
        } => {
            store
                .attach_product(active, &folder, &target_kind, &id)
                .map_err(error)?;
            serde_json::Value::Null
        }
        ResolveProduct { folder, id, scope } => {
            super::main_window(&view)?;
            if scope != *active {
                return Err("当前资料档案已切换。".into());
            }
            let selected = store
                .references(active, &folder)
                .map_err(error)?
                .into_iter()
                .find(|reference| reference.id == id)
                .ok_or("此引用已移除。")?;
            let route = store.product_route(active, &selected).map_err(error)?;
            serde_json::json!({"route":route})
        }
        Create { title } => {
            serde_json::json!({"id":store.create_folder(active,&title).map_err(error)?})
        }
        Delete { folder } => {
            store.delete_folder(active, &folder).map_err(error)?;
            serde_json::Value::Null
        }
        List { folder } => {
            let refs = store.references(active, &folder).map_err(error)?;
            let source = store.clone();
            let active = active.clone();
            let list = tauri::async_runtime::spawn_blocking(move || {
                refs.into_iter()
                    .map(|r| {
                        let status = if r.kind == "local" {
                            status(&r)
                        } else if source.product_route(&active, &r).is_ok() {
                            "available"
                        } else {
                            "missing"
                        };
                        ReferenceInfo {
                            id: r.id,
                            title: r.title,
                            status,
                            kind: r.kind,
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .await
            .map_err(error)?;
            if profile(&app).await?.key != owner.key {
                return Err("当前档案已切换。".into());
            }
            serde_json::to_value(list).map_err(error)?
        }
        Pick {
            folder,
            directory,
            replace,
        } => {
            if let Some(path) = pick(&view, directory).await? {
                let selected =
                    tauri::async_runtime::spawn_blocking(move || reference(Path::new(&path)))
                        .await
                        .map_err(error)??;
                if let Some(id) = replace {
                    store
                        .replace_reference(active, &folder, &id, &selected)
                        .map_err(error)?;
                } else {
                    store.attach(active, &folder, &selected).map_err(error)?;
                }
            }
            serde_json::Value::Null
        }
        Remove { folder, id } => {
            store
                .remove_reference(active, &folder, &id)
                .map_err(error)?;
            serde_json::Value::Null
        }
        Sort { folder, ids } => {
            store.reorder(active, &folder, &ids).map_err(error)?;
            serde_json::Value::Null
        }
        Open { folder, id } => {
            let refer = store
                .references(active, &folder)
                .map_err(error)?
                .into_iter()
                .find(|r| r.id == id)
                .ok_or("此引用已移除。")?;
            if refer.kind != "local" {
                let route = store.product_route(active, &refer).map_err(error)?;
                app.emit_to(
                    "main",
                    "desktop-workbench:reference",
                    serde_json::json!({"route":route,"scope":active,"folder":folder,"id":id}),
                )
                .map_err(error)?;
                return Ok(serde_json::Value::Null);
            }
            let key = super::digest(&refer.identity);
            let dispatch = store.clone();
            let dispatch_profile = active.clone();
            tauri::async_runtime::spawn_blocking(move || {
                dispatch
                    .with_active_profile(&dispatch_profile, || {
                        if status(&refer) != "available" {
                            return Err("找不到原项目，请重新绑定。".to_owned());
                        }
                        let path = HSTRING::from(&refer.path);
                        let result = unsafe {
                            ShellExecuteW(
                                None,
                                w!("open"),
                                &path,
                                PCWSTR::null(),
                                PCWSTR::null(),
                                SW_SHOWNORMAL,
                            )
                        };
                        if result.0 as isize > 32 {
                            Ok(())
                        } else {
                            Err("Windows 无法打开此项目。".into())
                        }
                    })
                    .map_err(error)?
            })
            .await
            .map_err(error)??;
            if state.data.lock().await.usage_scope.as_deref() == Some(&owner.key) {
                store
                    .record_file_open(active, &owner.key, &key)
                    .map_err(error)?;
            }
            serde_json::Value::Null
        }
        ArmDrop { folder } => {
            if !drop_enabled() {
                return Err("原生拖入仍待兼容性验收，请使用文件选择器。".into());
            }
            store.references(active, &folder).map_err(error)?;
            *state.drop.0.lock().map_err(error)? = Some(DropTarget {
                window: view.window().label().to_owned(),
                profile: owner.key,
                folder,
                paths: Vec::new(),
            });
            serde_json::Value::Null
        }
        DisarmDrop => {
            let mut drop = state.drop.0.lock().map_err(error)?;
            if drop
                .as_ref()
                .is_some_and(|target| target.window == view.window().label())
            {
                *drop = None;
            }
            serde_json::Value::Null
        }
        AddDropped { folder } => {
            let paths = state
                .drop
                .0
                .lock()
                .map_err(error)?
                .take()
                .filter(|t| {
                    t.profile == owner.key
                        && t.folder == folder
                        && t.window == view.window().label()
                })
                .ok_or("请先在格子中开启接收拖入。")?
                .paths;
            let mut kept = 0;
            let mut skipped = 0;
            for path in paths {
                match reference(&path) {
                    Ok(item) => {
                        store.attach(active, &folder, &item).map_err(error)?;
                        kept += 1;
                    }
                    Err(_) => skipped += 1,
                }
            }
            serde_json::json!({"added":kept,"skipped":skipped})
        }
    };
    Ok(result)
}

pub(super) fn drop_enabled() -> bool {
    std::env::var("YILIAN_DESKTOP_ORGANIZER_OLE_DROP").as_deref() == Ok("1")
}
