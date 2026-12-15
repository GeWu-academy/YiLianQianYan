use super::strerr;
use serde::Serialize;
use windows::{
    core::{w, Interface, PCSTR, PCWSTR, PWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        System::Ole::IObjectWithSite,
        UI::{
            Shell::{
                DefSubclassProc, IContextMenu, IContextMenu2, IContextMenu3, IShellView,
                RemoveWindowSubclass, SHGetDesktopFolder, SetWindowSubclass, CMF_NORMAL,
                CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFOEX, SEE_MASK_UNICODE, SVGIO_BACKGROUND,
            },
            WindowsAndMessaging::*,
        },
    },
};

const FIRST: u32 = 1;
const LAST: u32 = 0x7fff;

pub(super) struct Menu(HMENU);
impl Drop for Menu {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.0);
        }
    }
}
struct Owner(HWND);
impl Drop for Owner {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Entry {
    index: u32,
    label: String,
    enabled: bool,
    checked: bool,
    submenu: bool,
}

pub(super) struct BackgroundMenu {
    handle: Menu,
    context: IContextMenu,
    extended: Messages,
    view: HWND,
    origin: POINT,
    last: u32,
}
struct Messages {
    two: Option<IContextMenu2>,
    three: Option<IContextMenu3>,
}
impl Messages {
    unsafe fn forward(&self, msg: u32, w: WPARAM, l: LPARAM) -> Option<LRESULT> {
        if let Some(three) = &self.three {
            let mut result = LRESULT(0);
            if three.HandleMenuMsg2(msg, w, l, Some(&mut result)).is_ok() {
                return Some(result);
            }
        }
        if msg != WM_MENUCHAR {
            self.two.as_ref()?.HandleMenuMsg(msg, w, l).ok()?;
            return Some(LRESULT(0));
        }
        None
    }
}

struct Popup<'a> {
    messages: &'a Messages,
    root: HMENU,
    index: u32,
}
unsafe extern "system" fn popup_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    if matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR | WM_UNINITMENUPOPUP
    ) {
        let popup = &*(data as *const Popup<'_>);
        let arg = if msg == WM_INITMENUPOPUP && w.0 == popup.root.0 as usize {
            LPARAM(popup.index as isize)
        } else {
            l
        };
        if let Some(result) = popup.messages.forward(msg, w, arg) {
            return result;
        }
    }
    DefSubclassProc(hwnd, msg, w, l)
}

fn title(raw: &str) -> String {
    let mut out = String::new();
    let text = raw.split('\t').next().unwrap_or("").trim();
    let text = text
        .rsplit_once("(&")
        .and_then(|(name, suffix)| {
            let key = suffix.strip_suffix(')')?;
            (key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric()).then_some(name.trim_end())
        })
        .unwrap_or(text);
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if chars.peek() == Some(&'&') {
                chars.next();
                out.push('&');
            }
        } else {
            out.push(ch);
        }
    }
    out.trim().to_owned()
}

unsafe fn details(menu: HMENU, index: u32) -> Result<(MENUITEMINFOW, String), String> {
    let mut info = MENUITEMINFOW {
        cbSize: size_of::<MENUITEMINFOW>() as u32,
        fMask: MIIM_STRING | MIIM_FTYPE | MIIM_STATE | MIIM_ID | MIIM_SUBMENU,
        ..Default::default()
    };
    GetMenuItemInfoW(menu, index, true, &mut info).map_err(strerr)?;
    let mut buffer = vec![0u16; info.cch as usize + 1];
    info.dwTypeData = PWSTR(buffer.as_mut_ptr());
    info.cch = buffer.len() as u32;
    GetMenuItemInfoW(menu, index, true, &mut info).map_err(strerr)?;
    info.dwTypeData = PWSTR::null();
    let label = String::from_utf16_lossy(&buffer[..info.cch as usize]);
    Ok((info, title(&label)))
}

impl BackgroundMenu {
    pub(super) unsafe fn from_view(view: &IShellView, origin: POINT) -> Result<Self, String> {
        let context: IContextMenu = view.GetItemObject(SVGIO_BACKGROUND).map_err(strerr)?;
        Self::query(context, view.GetWindow().map_err(strerr)?, origin)
    }

    pub(super) unsafe fn desktop(view: &IShellView, origin: POINT) -> Result<Self, String> {
        if let Ok(menu) = Self::from_view(view, origin) {
            return Ok(menu);
        }
        // Some Explorer builds/extensions do not marshal their menu. Bind the local
        // desktop folder's own verbs to the live view, keeping the Explorer menu available.
        let hwnd = view.GetWindow().map_err(strerr)?;
        let folder = SHGetDesktopFolder().map_err(strerr)?;
        let context: IContextMenu = folder.CreateViewObject(hwnd).map_err(strerr)?;
        if let Ok(object) = context.cast::<IObjectWithSite>() {
            let _ = object.SetSite(view);
        }
        Self::query(context, hwnd, origin)
    }

    unsafe fn query(context: IContextMenu, view: HWND, origin: POINT) -> Result<Self, String> {
        let handle = Menu(CreatePopupMenu().map_err(strerr)?);
        let hr = context.QueryContextMenu(handle.0, 0, FIRST, LAST, CMF_NORMAL);
        hr.ok().map_err(strerr)?;
        let last = FIRST
            .saturating_add(hr.0 as u32 & 0xffff)
            .saturating_sub(1)
            .min(LAST);
        let extended = Messages {
            two: context.cast().ok(),
            three: context.cast().ok(),
        };
        extended.forward(WM_INITMENUPOPUP, WPARAM(handle.0 .0 as usize), LPARAM(0));
        Ok(Self {
            handle,
            context,
            extended,
            view,
            origin,
            last,
        })
    }

    pub(super) unsafe fn items(&self) -> Result<Vec<Entry>, String> {
        let mut entries = Vec::new();
        let count = GetMenuItemCount(Some(self.handle.0));
        if count < 0 {
            return Err(windows::core::Error::from_win32().to_string());
        }
        for index in 0..count as u32 {
            let (info, label) = details(self.handle.0, index)?;
            let submenu = !info.hSubMenu.is_invalid();
            if info.fType.contains(MFT_SEPARATOR) || label.is_empty() {
                continue;
            }
            let executable = submenu || (FIRST..=self.last).contains(&info.wID);
            entries.push(Entry {
                index,
                label,
                submenu,
                enabled: executable && (info.fState.0 & MFS_DISABLED.0) == 0,
                checked: info.fState.contains(MFS_CHECKED),
            });
        }
        Ok(entries)
    }

    pub(super) unsafe fn select(
        &self,
        index: u32,
        point: POINT,
        parents: Option<RECT>,
        left: bool,
    ) -> Result<bool, String> {
        let (info, label) = details(self.handle.0, index)?;
        if label.is_empty()
            || (info.fState.0 & MFS_DISABLED.0) != 0
            || info.fType.contains(MFT_SEPARATOR)
        {
            return Err("这个 Windows 菜单项当前不可用".into());
        }
        let command = if info.hSubMenu.is_invalid() {
            info.wID
        } else {
            return self.track(info.hSubMenu, index, point, parents, left);
        };
        self.invoke(command).map(|()| true)
    }

    pub(super) unsafe fn item(
        context: IContextMenu,
        view: HWND,
        point: POINT,
    ) -> Result<Self, String> {
        Self::query(context, view, point)
    }

    pub(super) unsafe fn show_item(&self) -> Result<(), String> {
        self.track(self.handle.0, 0, self.origin, None, false)
            .map(|_| ())
    }

    unsafe fn track(
        &self,
        handle: HMENU,
        index: u32,
        point: POINT,
        parents: Option<RECT>,
        left: bool,
    ) -> Result<bool, String> {
        let owner = Owner(
            CreateWindowExW(
                WS_EX_TOOLWINDOW,
                w!("STATIC"),
                PCWSTR::null(),
                WS_POPUP,
                point.x,
                point.y,
                1,
                1,
                None,
                None,
                None,
                None,
            )
            .map_err(strerr)?,
        );
        let popup = Popup {
            messages: &self.extended,
            root: handle,
            index,
        };
        SetWindowSubclass(owner.0, Some(popup_proc), 1, &popup as *const _ as usize)
            .ok()
            .map_err(strerr)?;
        // The owner is transient and only acquires focus after an explicit menu choice.
        let previous = GetForegroundWindow();
        let _ = SetForegroundWindow(owner.0);
        let exclusion = parents.map(|bounds| TPMPARAMS {
            cbSize: size_of::<TPMPARAMS>() as u32,
            rcExclude: bounds,
        });
        let alignment = if left { TPM_RIGHTALIGN } else { TPM_LEFTALIGN };
        let id = TrackPopupMenuEx(
            handle,
            (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_WORKAREA | alignment).0,
            point.x,
            point.y,
            owner.0,
            exclusion.as_ref().map(|params| params as *const _),
        )
        .0 as u32;
        let _ = RemoveWindowSubclass(owner.0, Some(popup_proc), 1);
        let active = GetForegroundWindow();
        if active == owner.0 && !previous.is_invalid() {
            let _ = SetForegroundWindow(previous);
        }
        if id == 0 {
            // An app switch dismisses the menu chain. Esc only goes up one level.
            return Ok(!active.is_invalid() && active != previous && active != owner.0);
        }

        self.invoke(id).map(|()| true)
    }

    unsafe fn invoke(&self, command: u32) -> Result<(), String> {
        if !(FIRST..=self.last).contains(&command) {
            return Err("Windows 命令已失效，请重新打开菜单".into());
        }
        let offset = (command - FIRST) as usize;
        let ci = CMINVOKECOMMANDINFOEX {
            cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
            hwnd: self.view,
            lpVerb: PCSTR(offset as _),
            lpVerbW: PCWSTR(offset as _),
            fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
            ptInvoke: self.origin,
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        self.context
            .InvokeCommand((&ci as *const CMINVOKECOMMANDINFOEX).cast())
            .map_err(strerr)
    }
}

#[cfg(test)]
#[path = "menu/tests.rs"]
mod tests;
