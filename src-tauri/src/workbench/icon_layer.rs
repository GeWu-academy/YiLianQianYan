//! Temporarily clip Explorer's icon list on the workbench monitor only.
//! No wallpaper window, persistent Explorer setting, file move or icon move.
use std::{
    cell::RefCell,
    io::Read,
    os::windows::process::CommandExt,
    process::{ChildStdin, Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
};
use windows::{
    core::{w, HRESULT, PCWSTR},
    Win32::{
        Foundation::{
            CloseHandle, ERROR_INVALID_PARAMETER, HANDLE, HWND, LPARAM, LRESULT, RECT,
            WAIT_OBJECT_0, WPARAM,
        },
        Graphics::Gdi::{
            CombineRgn, CreateRectRgn, DeleteObject, EqualRgn, GetWindowRgn, SetWindowRgn, HRGN,
            RGN_COPY, RGN_DIFF,
        },
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                FindWindowExW, GetAncestor, GetPropW, GetShellWindow, GetWindowRect,
                GetWindowThreadProcessId, IsWindowVisible, RemovePropW, SetPropW, GA_PARENT,
                WM_NCDESTROY, WM_SHOWWINDOW,
            },
        },
    },
};

const OWNER: PCWSTR = w!("YiLianQianYan.DesktopIconRegion");
const SUBCLASS: usize = 0x594c4952;
static SERIAL: AtomicUsize = AtomicUsize::new(1);
thread_local! { static ACTIVE:RefCell<Option<Lease>>=const{RefCell::new(None)}; }

struct Lease {
    board: HWND,
    list: HWND,
    token: usize,
    area: [i32; 4],
    // Closing the last writer wakes the small, non-UI recovery process.
    _pipe: ChildStdin,
}

unsafe fn pid(hwnd: HWND) -> u32 {
    let mut id = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut id));
    id
}

unsafe fn list_for(parent: HWND) -> Option<HWND> {
    let shell = GetShellWindow();
    if shell.is_invalid() || parent.is_invalid() {
        return None;
    }
    let owner = pid(shell);
    let view = FindWindowExW(Some(parent), None, w!("SHELLDLL_DefView"), PCWSTR::null()).ok()?;
    let list = FindWindowExW(Some(view), None, w!("SysListView32"), PCWSTR::null()).ok()?;
    (owner != 0 && [parent, view, list].into_iter().all(|h| pid(h) == owner)).then_some(list)
}

// The installer or a process-tree shutdown can terminate the watcher and
// its parent together. A terminated process can still have an open handle.
unsafe fn owner_exited(token: usize) -> bool {
    let owner = (token >> 16) as u32;
    if owner == 0 || owner == std::process::id() {
        return false;
    }
    match OpenProcess(PROCESS_SYNCHRONIZE, false, owner) {
        Ok(handle) => {
            let exited = WaitForSingleObject(handle, 0) == WAIT_OBJECT_0;
            let _ = CloseHandle(handle);
            exited
        }
        Err(e) => e.code() == HRESULT::from_win32(ERROR_INVALID_PARAMETER.0),
    }
}

pub(super) unsafe fn recover_orphan(parent: HWND) {
    let Some(list) = list_for(parent) else { return };
    let token = GetPropW(list, OWNER).0 as usize;
    if owner_exited(token) {
        restore(list, token);
    }
}

unsafe fn restore(list: HWND, token: usize) {
    if token == 0 || GetPropW(list, OWNER).0 as usize != token {
        return;
    }
    if SetWindowRgn(list, None, true) != 0 {
        let _ = RemovePropW(list, OWNER);
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        unsafe { restore(self.list, self.token) }
    }
}

// A pending read ends even when the desktop process terminates abnormally.
// The helper can only clear a matching region on the current Shell's ListView.
pub(crate) fn recover_after_exit() {
    let mut args = std::env::args_os().skip(2);
    let mut parse = || args.next()?.to_str()?.parse::<usize>().ok();
    let (Some(raw), Some(token)) = (parse(), parse()) else {
        return;
    };
    let mut byte = [0_u8; 1];
    let _ = std::io::stdin().read(&mut byte);
    unsafe {
        let list = HWND(raw as _);
        let host = GetAncestor(GetAncestor(list, GA_PARENT), GA_PARENT);
        if list_for(host) == Some(list) {
            restore(list, token);
        }
    }
}

fn watch(list: HWND, token: usize) -> Result<ChildStdin, String> {
    let exe = std::env::current_exe().map_err(super::strerr)?;
    let mut child = Command::new(exe)
        .arg("--desktop-icon-recovery")
        .arg((list.0 as usize).to_string())
        .arg(token.to_string())
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(super::strerr)?;
    child
        .stdin
        .take()
        .ok_or_else(|| "无法准备系统图标恢复。".into())
}

struct Region(HRGN);
impl Region {
    unsafe fn new([l, t, r, b]: [i32; 4]) -> Result<Self, String> {
        let handle = CreateRectRgn(l, t, r, b);
        if handle.is_invalid() {
            return Err("桌面显示区域不可用".into());
        }
        Ok(Self(handle))
    }
}
impl Drop for Region {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.0.into());
        }
    }
}

fn intersection(list: RECT, board: RECT) -> Option<[i32; 4]> {
    let l = list.left.max(board.left);
    let t = list.top.max(board.top);
    let r = list.right.min(board.right);
    let b = list.bottom.min(board.bottom);
    (l < r && t < b).then_some([l - list.left, t - list.top, r - list.left, b - list.top])
}

pub(super) fn release(board: HWND) {
    ACTIVE.with(|state| {
        let mut slot = state.borrow_mut();
        if slot.as_ref().is_some_and(|v| v.board == board) {
            slot.take();
        }
    });
}
unsafe extern "system" fn event(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY || (msg == WM_SHOWWINDOW && w.0 == 0) {
        release(hwnd);
        let _ = RemoveWindowSubclass(hwnd, Some(event), SUBCLASS);
    }
    DefSubclassProc(hwnd, msg, w, l)
}

pub(super) unsafe fn configure(board: HWND, enabled: bool) -> Result<(), String> {
    if !enabled || !IsWindowVisible(board).as_bool() {
        release(board);
        return Ok(());
    }
    let result = apply(board);
    if result.is_err() {
        release(board);
    }
    result
}

unsafe fn apply(board: HWND) -> Result<(), String> {
    let list = list_for(GetAncestor(board, GA_PARENT)).ok_or("找不到当前桌面的系统图标")?;
    let mut bounds = RECT::default();
    let mut surface = RECT::default();
    GetWindowRect(list, &mut bounds).map_err(super::strerr)?;
    GetWindowRect(board, &mut surface).map_err(super::strerr)?;
    let area = intersection(bounds, surface).ok_or("桌面工作区不在当前显示器")?;
    let saved = Region::new([0, 0, 0, 0])?;
    let expected = Region::new([0, 0, bounds.right - bounds.left, bounds.bottom - bounds.top])?;
    let cut = Region::new(area)?;
    if CombineRgn(Some(expected.0), Some(expected.0), Some(cut.0), RGN_DIFF).0 == 0 {
        return Err("无法计算桌面图标区域".into());
    }
    let matches = ACTIVE.with(|state| {
        state.borrow().as_ref().is_some_and(|lease| {
            lease.board == board
                && lease.list == list
                && lease.area == area
                && GetPropW(list, OWNER).0 as usize == lease.token
                && GetWindowRgn(list, saved.0).0 != 0
                && EqualRgn(expected.0, saved.0).as_bool()
        })
    });
    if matches {
        return Ok(());
    }
    ACTIVE.with(|s| {
        s.borrow_mut().take();
    });
    // Don't replace a custom region owned by another desktop utility.
    if GetWindowRgn(list, saved.0).0 != 0 || !GetPropW(list, OWNER).is_invalid() {
        return Err("系统图标正在由其他桌面工具管理".into());
    }
    let token =
        ((std::process::id() as usize) << 16) | (SERIAL.fetch_add(1, Ordering::Relaxed) & 0xffff);
    let pipe = watch(list, token)?;
    SetWindowSubclass(board, Some(event), SUBCLASS, 0)
        .ok()
        .map_err(super::strerr)?;
    SetPropW(list, OWNER, Some(HANDLE(token as _))).map_err(super::strerr)?;
    let lease = Lease {
        board,
        list,
        token,
        area,
        _pipe: pipe,
    };
    let transfer = Region::new([0, 0, 0, 0])?;
    if CombineRgn(Some(transfer.0), Some(expected.0), None, RGN_COPY).0 == 0
        || SetWindowRgn(list, Some(transfer.0), true) == 0
    {
        return Err("未能切换桌面图标".into());
    }
    std::mem::forget(transfer);
    if GetWindowRgn(list, saved.0).0 == 0 || !EqualRgn(saved.0, expected.0).as_bool() {
        return Err("未能核对桌面图标区域".into());
    }
    ACTIVE.with(|s| *s.borrow_mut() = Some(lease));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exited_owners_can_be_recovered() {
        unsafe {
            assert!(!owner_exited(0));
            assert!(!owner_exited(((std::process::id() as usize) << 16) | 1));
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "no-such-fixture"])
                .creation_flags(0x08000000)
                .stdout(Stdio::null())
                .spawn()
                .unwrap();
            let token = ((child.id() as usize) << 16) | 1;
            child.wait().unwrap();
            assert!(owner_exited(token));
        }
    }
    #[test]
    fn cut_is_local_to_the_board_even_with_a_negative_origin() {
        let list = RECT {
            left: -1920,
            top: 0,
            right: 2560,
            bottom: 1440,
        };
        assert_eq!(
            intersection(
                list,
                RECT {
                    left: 0,
                    top: 0,
                    right: 2560,
                    bottom: 1400
                }
            ),
            Some([1920, 0, 4480, 1400])
        );
        assert_eq!(
            intersection(
                list,
                RECT {
                    left: -1920,
                    top: -40,
                    right: 0,
                    bottom: 1080
                }
            ),
            Some([0, 0, 1920, 1080])
        );
        assert_eq!(
            intersection(
                list,
                RECT {
                    left: 2560,
                    top: 0,
                    right: 3300,
                    bottom: 700
                }
            ),
            None
        );
    }
}
