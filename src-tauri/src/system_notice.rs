//! Windows notification center. No network or external recipients.
fn body(title: &str, message: &str) -> Result<String, String> {
    let text = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    if title.trim().is_empty()
        || message.trim().is_empty()
        || title.chars().count() > 64
        || message.chars().count() > 300
        || title
            .chars()
            .chain(message.chars())
            .any(|c| c.is_control() && c != '\n' && c != '\r')
    {
        return Err("请填写通知标题和内容，标题最多 64 字，内容最多 300 字".into());
    }
    Ok(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
        text(title.trim()),
        text(message.trim())
    ))
}
#[tauri::command]
pub(crate) async fn notify_local(
    view: tauri::Webview,
    title: String,
    message: String,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("请在忆涟千言主窗口使用通知".into());
    }
    crate::browser::trusted_app_origin(&view)?;
    let xml = body(&title, &message)?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || deliver(&xml))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Err("请在 Windows 客户端使用系统通知".into())
}
#[cfg(windows)]
fn deliver(xml: &str) -> Result<(), String> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    let err = |e: windows::core::Error| {
        format!("Windows 通知服务未接受请求，请确认应用已安装并允许通知。{e}")
    };
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(err)?;
    let _guard = Apartment;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        "com.yilianqianyan.desktop",
    ))
    .map_err(err)?;
    // A newly installed desktop app may have no notification entry until its
    // first Show. In that case Windows still applies its normal delivery policy.
    match notifier.Setting() {
        Ok(NotificationSetting::Enabled) => {}
        Err(e)
            if e.code()
                == windows::core::HRESULT::from_win32(
                    windows::Win32::Foundation::ERROR_NOT_FOUND.0,
                ) => {}
        Ok(_) => {
            return Err("系统未允许通知，请在 Windows 设置 → 系统 → 通知中开启忆涟千言。".into())
        }
        Err(e) => return Err(err(e)),
    }
    let document = XmlDocument::new().map_err(err)?;
    document.LoadXml(&HSTRING::from(xml)).map_err(err)?;
    let toast = ToastNotification::CreateToastNotification(&document).map_err(err)?;
    notifier.Show(&toast).map_err(err)
}
#[test]
fn encodes_markup_as_plain_notification_text() {
    let xml = body("A & B", "<test>").unwrap();
    assert!(xml.contains("A &amp; B") && xml.contains("&lt;test&gt;"));
    assert!(body("", "test").is_err());
}
