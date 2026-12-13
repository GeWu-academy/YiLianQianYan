//! Deliver a Shell-created IDataObject directly to the product's registered
//! IDropTarget under the test point; no OS pointer movement or physical desktop.
use std::path::Path;
use tauri::{Manager, Webview};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::{POINT, POINTL},
        Graphics::Gdi::ClientToScreen,
        System::{Com::IDataObject, Ole::DROPEFFECT, SystemServices::MODIFIERKEYS_FLAGS},
        UI::{
            HiDpi::GetDpiForWindow,
            Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName},
            WindowsAndMessaging::WindowFromPoint,
        },
    },
};

#[tauri::command]
pub(crate) async fn fixture_desktop_shortcut_drag(
    view: Webview,
    kind: String,
    name: String,
    x: f64,
    y: f64,
    effects: u32,
) -> Result<u32, String> {
    let root = crate::browser::fixture_root().ok_or("仅可在隔离桌面测试档案中使用")?;
    if view.label() != super::LABEL || Path::new(&name).file_name() != Some(name.as_ref()) {
        return Err("请选择隔离桌面夹具文件".into());
    }
    let path = root.join("shortcuts").join(name);
    let board = view
        .app_handle()
        .get_webview_window(super::LABEL)
        .ok_or("缺少组件窗口")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.run_on_main_thread(move || {
        let result = (|| unsafe {
            let hwnd = board.hwnd().map_err(super::strerr)?;
            let scale = f64::from(GetDpiForWindow(hwnd)) / 96.;
            let mut point = POINT {
                x: (x * scale).round() as i32,
                y: (y * scale).round() as i32,
            };
            ClientToScreen(hwnd, &mut point)
                .ok()
                .map_err(|e| format!("ClientToScreen: {e}"))?;
            let hit = WindowFromPoint(point);
            let target = super::notifications::fixture_drop_target(hwnd, hit)
                .ok_or_else(|| format!("命中的 HWND {:?} 未注册组件拖放", hit))?;
            let mut effect = DROPEFFECT(effects);
            let pt = POINTL {
                x: point.x,
                y: point.y,
            };
            let keys = MODIFIERKEYS_FLAGS(1);
            match kind.as_str() {
                "enter" | "drop" => {
                    let filename = path.to_str().ok_or("夹具路径编码无效")?;
                    let parsing_name = if matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
                        if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_))) {
                        filename.strip_prefix(r"\\?\").unwrap_or(filename)
                    } else { filename };
                    let shell: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(parsing_name), None)
                        .map_err(|e| format!("SHCreateItemFromParsingName({parsing_name}): {e}"))?;
                    let data: IDataObject = shell
                        .BindToHandler(None, &BHID_DataObject)
                        .map_err(|e| format!("BindToHandler(BHID_DataObject): {e}"))?;
                    if kind == "enter" {
                        target.DragEnter(&data, keys, pt, &mut effect)
                    } else {
                        target.Drop(&data, keys, pt, &mut effect)
                    }
                }
                "over" => target.DragOver(keys, pt, &mut effect),
                "leave" => target.DragLeave(),
                _ => return Err("未知拖入测试事件".into()),
            }
            .map_err(|e| format!("IDropTarget.{kind}: {e}"))?;
            Ok(effect.0)
        })();
        let _ = tx.send(result);
    })
    .map_err(super::strerr)?;
    rx.await.map_err(super::strerr)?
}
