use super::{
    model::{digest, Bounds, Category, DesktopView, Icon, Monitor, Point, Snapshot, SortColumn},
    planner::Proposal,
};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};
use windows::{
    core::{Interface, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HANDLE, HWND, POINT, PROPERTYKEY, RECT, S_FALSE, S_OK},
        Graphics::Gdi::{
            ClientToScreen, CreateRectRgn, DeleteObject, GetRegionData, GetWindowRgn, RGNDATA,
            RGNDATAHEADER,
        },
        Security::{GetLengthSid, GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER},
        System::{
            Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
            RemoteDesktop::ProcessIdToSessionId,
            Threading::{GetCurrentProcess, OpenProcessToken},
        },
        UI::{
            HiDpi::{
                AreDpiAwarenessContextsEqual, GetDpiForWindow, GetThreadDpiAwarenessContext,
                GetWindowDpiAwarenessContext,
            },
            Shell::{
                Common::ITEMIDLIST, IFolderView, IFolderView2, ILCombine, IPersistFolder2,
                SHGetNameFromIDList, FOLDERVIEWMODE, FWF_SNAPTOGRID, SIGDN_DESKTOPABSOLUTEPARSING,
                SIGDN_FILESYSPATH, SIGDN_NORMALDISPLAY, SORTCOLUMN, SORTDIRECTION, SVGIO_ALLVIEW,
                SVSI_POSITIONITEM,
            },
            WindowsAndMessaging::{
                GetAncestor, GetShellWindow, GetWindowRect, GetWindowThreadProcessId,
                IsWindowVisible, GA_PARENT,
            },
        },
    },
};

type Request = Box<dyn FnOnce() + Send>;

#[derive(Default)]
pub(super) struct Reader {
    sender: Mutex<Option<mpsc::SyncSender<Request>>>,
    busy: Arc<AtomicBool>,
}

impl Reader {
    pub async fn read(
        &self,
        monitors: Vec<Monitor>,
        board: Option<usize>,
    ) -> Result<DesktopView, String> {
        self.submit(move || read_desktop(monitors, board).map(|shell| shell.model))
            .await
    }

    pub async fn submit<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let (reply, response) = tokio::sync::oneshot::channel();
        let busy = Arc::clone(&self.busy);
        let request: Request = Box::new(move || {
            let result = Apartment::initialize().and_then(|_sta| work());
            busy.store(false, Ordering::Release);
            let _ = reply.send(result);
        });
        {
            let mut sender = self.sender.lock().map_err(|_| "桌面读取线程不可用")?;
            if sender.is_none() {
                let (tx, rx) = mpsc::sync_channel::<Request>(1);
                std::thread::Builder::new()
                    .name("yilian-shell-sta".into())
                    .spawn(move || {
                        while let Ok(request) = rx.recv() {
                            request();
                        }
                    })
                    .map_err(|e| e.to_string())?;
                *sender = Some(tx);
            }
            if self.busy.swap(true, Ordering::AcqRel) {
                return Err("Explorer 仍在处理上一次读取。".into());
            }
            if sender.as_ref().unwrap().try_send(request).is_err() {
                self.busy.store(false, Ordering::Release);
                return Err("桌面读取线程不可用。".into());
            }
        }
        tokio::time::timeout(Duration::from_secs(6), response)
            .await
            .map_err(|_| "Explorer 暂未响应。")?
            .map_err(|_| "桌面读取线程已结束。")?
    }
}

struct Apartment;
impl Apartment {
    fn initialize() -> Result<Self, String> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(stringify)?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

#[path = "surface_icons.rs"]
pub(crate) mod surface_icons;
struct Pidl(*mut ITEMIDLIST);
impl Drop for Pidl {
    fn drop(&mut self) {
        unsafe {
            CoTaskMemFree(Some(self.0.cast()));
        }
    }
}

#[cfg(test)]
mod ole_tests {
    use super::super::execution::LayoutView;
    use super::*;
    use windows::{
        core::{w, HSTRING},
        Win32::{
            System::{
                Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL, TYMED_ISTREAM},
                DataExchange::RegisterClipboardFormatW,
                Ole::CF_HDROP,
            },
            UI::Shell::{ILFindLastID, SHCreateDataObject, SHParseDisplayName},
        },
    };

    #[test]
    #[ignore = "reads the current Explorer desktop metadata without moving icons"]
    fn physical_desktop_read_only_preview() {
        use windows::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
        };
        use windows::Win32::UI::HiDpi::SetThreadDpiAwarenessContext;
        let _sta = Apartment::initialize().unwrap();
        let (previous, monitor) = unsafe {
            let shell = GetShellWindow();
            assert!(!shell.is_invalid());
            let previous = SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(shell));
            let primary = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            assert!(GetMonitorInfoW(primary, &mut info).as_bool());
            (
                previous,
                Monitor {
                    id: "primary".into(),
                    dpi: GetDpiForWindow(shell),
                    work_area: Bounds {
                        x: info.rcWork.left,
                        y: info.rcWork.top,
                        width: info.rcWork.right - info.rcWork.left,
                        height: info.rcWork.bottom - info.rcWork.top,
                    },
                },
            )
        };
        let result = read_desktop(vec![monitor], None);
        unsafe {
            SetThreadDpiAwarenessContext(previous);
        }
        let snapshot = result.unwrap().snapshot("physical-read-only").unwrap();
        let view = &snapshot.view;
        let rules = serde_json::from_value(serde_json::json!({"strategy":"by_name"})).unwrap();
        let plan = super::super::planner::plan(&snapshot, rules).unwrap();
        if view.auto_arrange == Some(true) {
            assert!(plan.shell_sort.is_some());
            let by_type =
                serde_json::from_value(serde_json::json!({"strategy":"by_type"})).unwrap();
            let types = super::super::planner::plan(&snapshot, by_type).unwrap();
            assert!(types.shell_sort.is_some());
            assert!(!plan.blocked || !types.blocked);
            println!(
                "system_sort_preview: name_available={} type_available={}",
                !plan.blocked, !types.blocked
            );
        }
        println!("sort_columns={:?}", view.sort_columns);
        println!("Explorer read-only preview: count={} auto_arrange={:?} snap_to_grid={:?} spacing={:?} dpi={} projection={} preview_moves={} blocked={}",
            view.icons.len(),view.auto_arrange,view.snap_to_grid,view.spacing,view.monitors[0].dpi,view.projection_valid,plan.moved,plan.blocked);
    }

    #[test]
    fn shell_local_file_data_formats_are_probed_without_reading_contents() {
        let _sta = Apartment::initialize().unwrap();
        let root = std::env::temp_dir().join(format!("yilian-shell-drop-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("shell-test.txt");
        std::fs::write(&path, b"pure fixture").unwrap();
        let flags = unsafe {
            let mut parent = Pidl(std::ptr::null_mut());
            let mut child = Pidl(std::ptr::null_mut());
            SHParseDisplayName(
                &HSTRING::from(root.as_os_str()),
                None,
                &mut parent.0,
                0,
                None,
            )
            .unwrap();
            SHParseDisplayName(
                &HSTRING::from(path.as_os_str()),
                None,
                &mut child.0,
                0,
                None,
            )
            .unwrap();
            let relative = [ILFindLastID(child.0).cast_const()];
            let data: IDataObject =
                SHCreateDataObject(Some(parent.0), Some(&relative), None).unwrap();
            let formats = [
                (CF_HDROP.0, -1, TYMED_HGLOBAL.0),
                (
                    RegisterClipboardFormatW(w!("Shell IDList Array")) as u16,
                    -1,
                    TYMED_HGLOBAL.0,
                ),
                (
                    RegisterClipboardFormatW(w!("FileGroupDescriptorW")) as u16,
                    -1,
                    TYMED_HGLOBAL.0,
                ),
                (
                    RegisterClipboardFormatW(w!("FileContents")) as u16,
                    0,
                    TYMED_ISTREAM.0,
                ),
            ];
            formats.map(|(cf, index, medium)| {
                data.QueryGetData(&FORMATETC {
                    cfFormat: cf,
                    ptd: std::ptr::null_mut(),
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: index,
                    tymed: medium as u32,
                }) == S_OK
            })
        };
        assert!(
            flags[0] || flags[1],
            "Shell data object must describe local file identities"
        );
        println!("Shell file IDataObject formats CF_HDROP/CIDA/FD/FC: {flags:?}");
        assert_eq!(std::fs::read(&path).unwrap(), b"pure fixture");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
struct ShellString(PWSTR);
impl Drop for ShellString {
    fn drop(&mut self) {
        unsafe {
            CoTaskMemFree(Some(self.0 .0.cast()));
        }
    }
}

fn stringify(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn current_session() -> Result<u32, String> {
    let mut id = 0;
    unsafe {
        ProcessIdToSessionId(std::process::id(), &mut id).map_err(stringify)?;
    }
    Ok(id)
}

pub(super) fn user_identity() -> Result<String, String> {
    struct Token(HANDLE);
    impl Drop for Token {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    unsafe {
        let mut handle = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle).map_err(stringify)?;
        let token = Token(handle);
        let mut size = 0;
        let _ = GetTokenInformation(token.0, TokenUser, None, 0, &mut size);
        if size < size_of::<TOKEN_USER>() as u32 {
            return Err("无法读取 Windows 用户身份。".into());
        }
        let mut buf = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        GetTokenInformation(
            token.0,
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            size,
            &mut size,
        )
        .map_err(stringify)?;
        let sid = (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        Ok(digest(std::slice::from_raw_parts(
            sid.0.cast::<u8>(),
            GetLengthSid(sid) as usize,
        )))
    }
}

pub(super) struct ShellDesktop {
    pub model: DesktopView,
    folder: IFolderView,
    children: BTreeMap<String, Pidl>,
}

impl super::execution::LayoutView for ShellDesktop {
    fn apply_layout(&self, plan: &Proposal) -> Result<(), String> {
        if let Some(sort) = &plan.shell_sort {
            let columns = sort
                .after
                .iter()
                .map(|key| {
                    let id = uuid::Uuid::parse_str(&key.format_id).map_err(stringify)?;
                    Ok(SORTCOLUMN {
                        propkey: PROPERTYKEY {
                            fmtid: windows::core::GUID::from_u128(id.as_u128()),
                            pid: key.property_id,
                        },
                        direction: SORTDIRECTION(key.direction),
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            return unsafe {
                self.folder.cast::<IFolderView2>().and_then(|view| {
                    if columns.is_empty() {
                        // Explorer represents its implicit order as a null SORTCOLUMN array.
                        (Interface::vtable(&view).SetSortColumns)(
                            Interface::as_raw(&view),
                            std::ptr::null(),
                            0,
                        )
                        .ok()
                    } else {
                        view.SetSortColumns(&columns)
                    }
                })
            }
            .map_err(stringify);
        }
        let mut children = Vec::new();
        let mut points = Vec::new();
        for item in plan.entries.iter().filter(|item| item.before != item.after) {
            let current = self
                .model
                .icons
                .iter()
                .find(|icon| icon.id == item.id)
                .filter(|icon| icon.screen == item.before && icon.category != Category::Shell)
                .ok_or("有图标已变更或无法应用原生坐标。")?;
            children.push(
                self.children
                    .get(&current.id)
                    .ok_or("Explorer 项目已不可用。")?
                    .0
                    .cast_const(),
            );
            points.push(POINT {
                x: item.after.x - self.model.view_origin.x,
                y: item.after.y - self.model.view_origin.y,
            });
        }
        if children.is_empty() {
            return Err("没有需要移动的图标。".into());
        }
        unsafe {
            self.folder
                .SelectAndPositionItems(
                    children.len() as u32,
                    children.as_ptr(),
                    Some(points.as_ptr()),
                    SVSI_POSITIONITEM.0 as u32,
                )
                .map_err(stringify)
        }
    }

    fn snapshot(&self, scope: &str) -> Result<Snapshot, String> {
        Snapshot::capture(self.model.clone(), scope)
    }
}

pub(super) fn read_desktop(
    monitors: Vec<Monitor>,
    board: Option<usize>,
) -> Result<ShellDesktop, String> {
    unsafe {
        let (raw, hwnd, explorer_pid, session) = active_desktop_view()?;
        let view: IFolderView = raw.cast().map_err(stringify)?;
        let auto_arrange = match (Interface::vtable(&view).GetAutoArrange)(Interface::as_raw(&view))
        {
            S_OK => Some(true),
            S_FALSE => Some(false),
            _ => None,
        };
        let snap_to_grid = view
            .cast::<IFolderView2>()
            .ok()
            .and_then(|v| v.GetCurrentFolderFlags().ok())
            .map(|flags| flags & FWF_SNAPTOGRID.0 as u32 != 0);
        let mut pixel_origin = POINT::default();
        let projected = ClientToScreen(hwnd, &mut pixel_origin).as_bool();
        let projection_valid = projected
            && AreDpiAwarenessContextsEqual(
                GetWindowDpiAwarenessContext(hwnd),
                GetThreadDpiAwarenessContext(),
            )
            .as_bool()
            && GetDpiForWindow(hwnd) > 0;
        let mut size = POINT::default();
        let _ = view.GetSpacing(&mut size);
        let folder: IPersistFolder2 = view.GetFolder().map_err(stringify)?;
        let parent = Pidl(folder.GetCurFolder().map_err(stringify)?);
        if parent.0.is_null() {
            return Err("Explorer 无法解析桌面文件夹身份。".into());
        }
        let count = view.ItemCount(SVGIO_ALLVIEW).map_err(stringify)?;
        if !(0..=2048).contains(&count) {
            return Err("当前桌面图标数量超出读取范围。".into());
        }
        let mut icons = Vec::with_capacity(count as usize);
        let mut children = BTreeMap::new();
        for index in 0..count {
            let partial = Pidl(view.Item(index).map_err(stringify)?);
            if partial.0.is_null() {
                return Err("Explorer 未返回图标身份。".into());
            }
            let point = view.GetItemPosition(partial.0).map_err(stringify)?;
            let absolute = Pidl(ILCombine(Some(parent.0), Some(partial.0)));
            if absolute.0.is_null() {
                return Err("Explorer 无法组合图标身份。".into());
            }
            let parse = name(&absolute, SIGDN_DESKTOPABSOLUTEPARSING)?;
            let title = name(&absolute, SIGDN_NORMALDISPLAY)?;
            // The Shell name is sufficient for discovery. Never read file contents or hydrate cloud links.
            let filesystem = name(&absolute, SIGDN_FILESYSPATH).ok();
            let (id, category, file_key) = filesystem
                .as_ref()
                .and_then(|p| {
                    let path = Path::new(p);
                    super::folders::identity(path).ok().map(|identity| {
                        (
                            digest(format!("{parse}\0{identity}")),
                            file_category(path),
                            Some(digest(identity)),
                        )
                    })
                })
                .unwrap_or_else(|| (digest(parse), Category::Shell, None));
            children.insert(id.clone(), partial);
            icons.push(Icon {
                id,
                title,
                category,
                file_key,
                view: Point {
                    x: point.x,
                    y: point.y,
                },
                screen: Point {
                    x: point.x.saturating_add(pixel_origin.x),
                    y: point.y.saturating_add(pixel_origin.y),
                },
            });
        }
        if view.ItemCount(SVGIO_ALLVIEW).map_err(stringify)? != count {
            return Err("读取过程中桌面发生变化，请重新读取。".into());
        }
        let reserved = if projection_valid {
            board
                .map(|h| board_regions(HWND(h as *mut _)))
                .transpose()?
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let sort_columns = view.cast::<IFolderView2>().ok().and_then(|folder| {
            let count = folder.GetSortColumnCount().ok()?;
            if count == 0 {
                return Some(Vec::new());
            }
            if !(1..=64).contains(&count) {
                return None;
            }
            let mut columns = vec![SORTCOLUMN::default(); count as usize];
            folder.GetSortColumns(&mut columns).ok()?;
            Some(
                columns
                    .into_iter()
                    .map(|col| SortColumn {
                        format_id: uuid::Uuid::from_u128(col.propkey.fmtid.to_u128()).to_string(),
                        property_id: col.propkey.pid,
                        direction: col.direction.0,
                    })
                    .collect(),
            )
        });
        let model = DesktopView {
            sort_columns,
            explorer_pid,
            shell_window: hwnd.0 as usize as u64,
            session,
            view_origin: Point {
                x: pixel_origin.x,
                y: pixel_origin.y,
            },
            projection_valid,
            spacing: Point {
                x: size.x,
                y: size.y,
            },
            auto_arrange,
            snap_to_grid,
            monitors,
            reserved,
            icons,
        };
        Ok(ShellDesktop {
            model,
            children,
            folder: view,
        })
    }
}

unsafe fn active_desktop_view(
) -> Result<(windows::Win32::UI::Shell::IShellView, HWND, u32, u32), String> {
    if super::super::platform::locked() {
        return Err("Windows 会话已锁定。".into());
    }
    let shell = GetShellWindow();
    if shell.is_invalid() {
        return Err("此 Windows 桌面没有可用的 Explorer Shell。".into());
    }
    let view = super::super::desktop_view::active().map_err(stringify)?;
    let hwnd = view.GetWindow().map_err(stringify)?;
    let mut explorer_pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut explorer_pid));
    let mut shell_pid = 0;
    GetWindowThreadProcessId(shell, Some(&mut shell_pid));
    let session = current_session()?;
    let mut shell_session = 0;
    ProcessIdToSessionId(explorer_pid, &mut shell_session).map_err(stringify)?;
    if explorer_pid == 0 || explorer_pid != shell_pid || session != shell_session {
        return Err("桌面视图与当前 Explorer 会话不一致。".into());
    }
    Ok((view, hwnd, explorer_pid, session))
}

pub(super) fn desktop_icon_size(parent: isize, resize: Option<IconResize>) -> Result<i32, String> {
    unsafe {
        let (view, hwnd, _, _) = active_desktop_view()?;
        if GetAncestor(hwnd, GA_PARENT).0 as isize != parent {
            return Err("Explorer 桌面正在切换，请重新读取图标大小。".into());
        }
        apply_icon_size(&view.cast().map_err(stringify)?, resize)
    }
}

#[derive(Clone, Copy)]
pub(in crate::workbench) enum IconResize {
    Exact { expected: i32, target: i32 },
    Step(i32),
}

fn icon_size_step(current: i32, steps: i32) -> i32 {
    const SIZES: [i32; 15] = [
        16, 24, 32, 40, 48, 56, 64, 72, 80, 96, 112, 128, 160, 192, 256,
    ];
    let index = match steps.cmp(&0) {
        std::cmp::Ordering::Greater => {
            SIZES.partition_point(|&size| size <= current) as i32 + steps - 1
        }
        std::cmp::Ordering::Less => SIZES.partition_point(|&size| size < current) as i32 + steps,
        std::cmp::Ordering::Equal => return current,
    };
    let target = SIZES[index.clamp(0, SIZES.len() as i32 - 1) as usize];
    if steps > 0 {
        target.max(current)
    } else {
        target.min(current)
    }
}

pub(in crate::workbench) fn apply_icon_size(
    view: &IFolderView2,
    resize: Option<IconResize>,
) -> Result<i32, String> {
    let (mut mode, mut size) = (FOLDERVIEWMODE::default(), 0);
    unsafe {
        view.GetViewModeAndIconSize(&mut mode, &mut size)
            .map_err(stringify)?;
        if let Some(resize) = resize {
            let target = match resize {
                IconResize::Exact { expected, target } if size == expected => target,
                IconResize::Exact { .. } => {
                    return Err("Windows 图标大小已变化，请重新读取后调整。".into())
                }
                IconResize::Step(steps) => icon_size_step(size, steps),
            };
            if size != target {
                view.SetViewModeAndIconSize(mode, target)
                    .map_err(stringify)?;
                view.GetViewModeAndIconSize(&mut mode, &mut size)
                    .map_err(stringify)?;
            }
        }
    }
    Ok(size)
}

unsafe fn name(pidl: &Pidl, kind: windows::Win32::UI::Shell::SIGDN) -> Result<String, String> {
    let value = ShellString(SHGetNameFromIDList(pidl.0, kind).map_err(stringify)?);
    if value.0.is_null() {
        return Err("Explorer 返回了空项目名称。".into());
    }
    value.0.to_string().map_err(stringify)
}

fn file_category(path: &Path) -> Category {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "lnk" | "url" | "exe" => Category::App,
        "pdf" | "txt" | "md" | "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "csv" => {
            Category::Document
        }
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => Category::Image,
        "mp4" | "mkv" | "mov" | "wav" | "mp3" | "flac" => Category::Media,
        _ => Category::Other,
    }
}

unsafe fn board_regions(board: HWND) -> Result<Vec<Bounds>, String> {
    if !IsWindowVisible(board).as_bool() {
        return Ok(Vec::new());
    }
    let mut outer = RECT::default();
    GetWindowRect(board, &mut outer).map_err(stringify)?;
    let region = CreateRectRgn(0, 0, 0, 0);
    if region.is_invalid() {
        return Err("无法读取忆涟工作台的占位。".into());
    }
    let result = (|| {
        if GetWindowRgn(board, region).0 == 0 {
            return Err("忆涟工作台尚未报告占位。".into());
        }
        let bytes = GetRegionData(region, 0, None) as usize;
        if bytes < size_of::<RGNDATAHEADER>() {
            return Err("工作台占位数据无效。".into());
        }
        let mut buffer = vec![0u32; bytes.div_ceil(size_of::<u32>())];
        let data = buffer.as_mut_ptr().cast::<RGNDATA>();
        if GetRegionData(region, bytes as u32, Some(data)) as usize != bytes {
            return Err("读取工作台占位失败。".into());
        }
        let header = (*data).rdh;
        let count = header.nCount as usize;
        let offset = header.dwSize as usize;
        if offset < size_of::<RGNDATAHEADER>()
            || offset > bytes
            || count > (bytes - offset) / size_of::<RECT>()
        {
            return Err("工作台占位矩形无效。".into());
        }
        let rects = (data.cast::<u8>().add(offset)).cast::<RECT>();
        Ok((0..count)
            .map(|i| {
                let rect = rects.add(i).read_unaligned();
                Bounds {
                    x: outer.left + rect.left,
                    y: outer.top + rect.top,
                    width: rect.right - rect.left,
                    height: rect.bottom - rect.top,
                }
            })
            .collect())
    })();
    let _ = DeleteObject(region.into());
    result
}
