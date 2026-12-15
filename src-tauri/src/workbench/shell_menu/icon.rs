//! Native item verbs are chosen by Windows on its own STA. The WebView only
//! supplies a catalog ID and one of the three visible entry points.
use super::{board, menu::BackgroundMenu, screen_point, strerr, Apartment};
use crate::workbench::{bridge, surface_icons};
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, POINT},
        System::Ole::OleInitialize,
        UI::{
            Shell::{
                BHID_SFUIObject, Common::ITEMIDLIST, IContextMenu, IShellItem,
                SHCreateItemFromIDList, SHOpenFolderAndSelectItems, ShellExecuteExW,
                SEE_MASK_FLAG_NO_UI, SEE_MASK_INVOKEIDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum IconAction {
    Location,
    Properties,
    Menu,
}

pub(super) unsafe fn item_menu(
    pidl: *const ITEMIDLIST,
    owner: HWND,
    point: POINT,
) -> Result<BackgroundMenu, String> {
    let item: IShellItem = SHCreateItemFromIDList(pidl).map_err(strerr)?;
    let context: IContextMenu = item.BindToHandler(None, &BHID_SFUIObject).map_err(strerr)?;
    BackgroundMenu::item(context, owner, point)
}

#[tauri::command]
pub(crate) async fn desktop_icon_action(
    view: tauri::Webview,
    app: tauri::AppHandle,
    scope: String,
    id: String,
    action: IconAction,
    x: f64,
    y: f64,
) -> Result<(), String> {
    if bridge::scope(&app).await? != scope {
        return Err("桌面档案已切换，请重新打开菜单".into());
    }
    let owner = board(&view)?;
    let point = screen_point(owner, x, y)?;
    let handle = owner.0 as usize;
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("desktop-icon-menu".into())
        .spawn(move || {
            let run = || unsafe {
                OleInitialize(None).map_err(strerr)?;
                let _sta = Apartment;
                let owner = HWND(handle as _);
                surface_icons::with_item(&id, |pidl| match action {
                    IconAction::Location => SHOpenFolderAndSelectItems(pidl, None, 0)
                        .map_err(|_| "Windows 无法定位此项目所在的文件夹".to_owned()),
                    IconAction::Properties => {
                        let mut exec = SHELLEXECUTEINFOW {
                            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
                            hwnd: owner,
                            fMask: SEE_MASK_INVOKEIDLIST | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
                            lpVerb: w!("properties"),
                            lpIDList: pidl.cast_mut().cast(),
                            nShow: SW_SHOWNORMAL.0,
                            ..Default::default()
                        };
                        ShellExecuteExW(&mut exec)
                            .map_err(|_| "此项目没有可用的 Windows 属性页".to_owned())
                    }
                    IconAction::Menu => item_menu(pidl, owner, point)?.show_item(),
                })
            };
            let _ = tx.send(run());
        })
        .map_err(strerr)?;
    rx.await.map_err(strerr)?
}
