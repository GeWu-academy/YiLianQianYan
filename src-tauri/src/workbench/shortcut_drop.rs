//! The widget only creates references. OLE supplies a new allowed-effects mask
//! even at Drop, so acknowledge COPY explicitly on every successful call.
use std::{cell::RefCell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, rc::Rc};
use windows::{
    core::{implement, Ref, Result as WinResult, BOOL},
    Win32::{
        Foundation::{HWND, LPARAM, POINT, POINTL},
        Graphics::Gdi::ScreenToClient,
        System::{
            Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, TYMED_HGLOBAL},
            Ole::{
                IDropTarget, IDropTarget_Impl, OleInitialize, OleUninitialize, RegisterDragDrop,
                ReleaseStgMedium, RevokeDragDrop, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY,
                DROPEFFECT_NONE,
            },
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::{
            Shell::{DragQueryFileW, HDROP},
            WindowsAndMessaging::{EnumChildWindows, IsChild},
        },
    },
};

pub(super) enum DropEvent {
    Enter {
        paths: Vec<PathBuf>,
        position: POINT,
    },
    Over {
        position: POINT,
    },
    Leave,
    Drop {
        paths: Vec<PathBuf>,
        position: POINT,
    },
}
pub(super) trait Receiver {
    fn allow(&self, paths: &[PathBuf]) -> bool;
    fn send(&self, event: DropEvent) -> bool;
}

struct Medium(STGMEDIUM);
impl Drop for Medium {
    fn drop(&mut self) {
        unsafe { ReleaseStgMedium(&mut self.0) };
    }
}
fn file_paths(data: Ref<'_, IDataObject>) -> Option<Vec<PathBuf>> {
    let format = FORMATETC {
        cfFormat: CF_HDROP.0,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    unsafe {
        let medium = Medium(data.as_ref()?.GetData(&format).ok()?);
        if medium.0.tymed != TYMED_HGLOBAL.0 as u32 {
            return None;
        }
        let files = HDROP(medium.0.u.hGlobal.0);
        let count = DragQueryFileW(files, u32::MAX, None);
        if count == 0 {
            return None;
        }
        let mut paths = Vec::new();
        for i in 0..count {
            let length = DragQueryFileW(files, i, None);
            let mut name = vec![0; length as usize + 1];
            if length == 0 || DragQueryFileW(files, i, Some(&mut name)) != length {
                return None;
            }
            paths.push(PathBuf::from(OsString::from_wide(&name[..length as usize])));
        }
        Some(paths)
    }
}

#[implement(IDropTarget)]
struct Target {
    board: HWND,
    receiver: Rc<dyn Receiver>,
    paths: RefCell<Option<Vec<PathBuf>>>,
}
impl Target_Impl {
    fn point(&self, raw: &POINTL) -> Option<POINT> {
        let mut point = POINT { x: raw.x, y: raw.y };
        unsafe { ScreenToClient(self.board, &mut point) }
            .as_bool()
            .then_some(point)
    }
    fn leave(&self) {
        if self.paths.take().is_some() {
            self.receiver.send(DropEvent::Leave);
        }
    }
}
#[allow(non_snake_case)]
impl IDropTarget_Impl for Target_Impl {
    fn DragEnter(
        &self,
        data: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        self.leave();
        let effect = unsafe { &mut *effect };
        let can_copy = effect.contains(DROPEFFECT_COPY);
        *effect = DROPEFFECT_NONE;
        if can_copy {
            if let (Some(paths), Some(position)) = (file_paths(data), self.point(pt)) {
                if self.receiver.allow(&paths)
                    && self.receiver.send(DropEvent::Enter {
                        paths: paths.clone(),
                        position,
                    })
                {
                    *self.paths.borrow_mut() = Some(paths);
                    *effect = DROPEFFECT_COPY;
                }
            }
        }
        Ok(())
    }
    fn DragOver(
        &self,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        let effect = unsafe { &mut *effect };
        let can_copy = effect.contains(DROPEFFECT_COPY);
        *effect = DROPEFFECT_NONE;
        if !can_copy {
            self.leave();
        }
        if can_copy && self.paths.borrow().is_some() {
            if let Some(position) = self.point(pt) {
                if self.receiver.send(DropEvent::Over { position }) {
                    *effect = DROPEFFECT_COPY;
                }
            }
        }
        Ok(())
    }
    fn DragLeave(&self) -> WinResult<()> {
        self.leave();
        Ok(())
    }
    fn Drop(
        &self,
        data: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        let effect = unsafe { &mut *effect };
        let can_copy = effect.contains(DROPEFFECT_COPY);
        *effect = DROPEFFECT_NONE;
        let Some(entered) = self.paths.take() else {
            return Ok(());
        };
        if can_copy {
            if let (Some(paths), Some(position)) = (file_paths(data), self.point(pt)) {
                if paths == entered
                    && self.receiver.allow(&paths)
                    && self.receiver.send(DropEvent::Drop { paths, position })
                {
                    *effect = DROPEFFECT_COPY;
                    return Ok(());
                }
            }
        }
        self.receiver.send(DropEvent::Leave);
        Ok(())
    }
}

pub(super) struct Registration {
    board: HWND,
    windows: Vec<HWND>,
    target: Option<IDropTarget>,
}
impl Registration {
    #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
    pub(super) fn fixture_target(&self, hit: HWND) -> Option<IDropTarget> {
        self.windows
            .contains(&hit)
            .then(|| self.target.as_ref().unwrap().clone())
    }
    #[cfg(test)]
    pub(super) fn target(&self) -> &IDropTarget {
        self.target.as_ref().unwrap()
    }
    pub(super) unsafe fn refresh(&mut self) {
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            (*(data.0 as *mut Vec<HWND>)).push(hwnd);
            true.into()
        }
        let mut children = vec![self.board];
        let _ = EnumChildWindows(
            Some(self.board),
            Some(collect),
            LPARAM(&mut children as *mut _ as isize),
        );
        self.windows.retain(|hwnd| children.contains(hwnd));
        for hwnd in children {
            if self.windows.contains(&hwnd) {
                continue;
            }
            let _ = RevokeDragDrop(hwnd);
            if RegisterDragDrop(hwnd, self.target.as_ref().unwrap()).is_ok() {
                self.windows.push(hwnd);
            }
        }
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        unsafe {
            for hwnd in &self.windows {
                if *hwnd == self.board || IsChild(self.board, *hwnd).as_bool() {
                    let _ = RevokeDragDrop(*hwnd);
                }
            }
            self.target.take();
            OleUninitialize();
        }
    }
}
pub(super) unsafe fn register(
    board: HWND,
    receiver: Rc<dyn Receiver>,
) -> Result<Registration, String> {
    OleInitialize(None).map_err(|e| e.to_string())?;
    let target: IDropTarget = Target {
        board,
        receiver,
        paths: RefCell::new(None),
    }
    .into();
    let mut owned = Registration {
        board,
        windows: Vec::new(),
        target: Some(target),
    };
    owned.refresh();
    if owned.windows.is_empty() {
        return Err("无法注册桌面拖入区域".into());
    }
    Ok(owned)
}
