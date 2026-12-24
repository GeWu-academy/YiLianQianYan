"""Build or inspect native test windows on the private workbench desktop."""
import ctypes
from ctypes import wintypes as wt
import json
import sys
import time

user = ctypes.WinDLL("user32", use_last_error=True)
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
gdi = ctypes.WinDLL("gdi32", use_last_error=True)
WS_CHILD = 0x40000000
WS_VISIBLE = 0x10000000
WS_POPUP = 0x80000000


def bind(dll, name, result, *args):
    function = getattr(dll, name)
    function.restype = result
    function.argtypes = args
    return function


get_thread_id = bind(kernel, "GetCurrentThreadId", wt.DWORD)
get_thread_desktop = bind(user, "GetThreadDesktop", wt.HANDLE, wt.DWORD)
get_object_info = bind(
    user, "GetUserObjectInformationW", wt.BOOL,
    wt.HANDLE, ctypes.c_int, ctypes.c_void_p, wt.DWORD, ctypes.POINTER(wt.DWORD),
)
name = ctypes.create_unicode_buffer(256)
length = wt.DWORD()
desktop = get_thread_desktop(get_thread_id())
if not get_object_info(desktop, 2, name, ctypes.sizeof(name), ctypes.byref(length)) or not name.value.startswith("YiLianWorkbenchQA-"):
    raise SystemExit("Requires the private workbench QA desktop.")

# Match Tauri's awareness for cross-process parenting and query physical pixels.
set_dpi_context = bind(user, "SetThreadDpiAwarenessContext", wt.HANDLE, wt.HANDLE)
if not set_dpi_context(ctypes.c_void_p(-4)):
    raise ctypes.WinError(ctypes.get_last_error())

find_window = bind(user, "FindWindowW", wt.HWND, wt.LPCWSTR, wt.LPCWSTR)
find_child = bind(user, "FindWindowExW", wt.HWND, wt.HWND, wt.HWND, wt.LPCWSTR, wt.LPCWSTR)
get_pid = bind(user, "GetWindowThreadProcessId", wt.DWORD, wt.HWND, ctypes.POINTER(wt.DWORD))
get_parent = bind(user, "GetAncestor", wt.HWND, wt.HWND, wt.UINT)
get_class = bind(user, "GetClassNameW", ctypes.c_int, wt.HWND, wt.LPWSTR, ctypes.c_int)
get_foreground = bind(user, "GetForegroundWindow", wt.HWND)
get_style = bind(user, "GetWindowLongW", wt.LONG, wt.HWND, ctypes.c_int)
get_rect = bind(user, "GetWindowRect", wt.BOOL, wt.HWND, ctypes.POINTER(wt.RECT))
get_window = bind(user, "GetWindow", wt.HWND, wt.HWND, wt.UINT)
get_dpi = bind(user, "GetDpiForWindow", wt.UINT, wt.HWND)
get_monitor = bind(user, "MonitorFromWindow", wt.HMONITOR, wt.HWND, wt.DWORD)
client_to_screen = bind(user, "ClientToScreen", wt.BOOL, wt.HWND, ctypes.POINTER(wt.POINT))
get_region = bind(user, "GetWindowRgn", ctypes.c_int, wt.HWND, wt.HANDLE)
create_region = bind(gdi, "CreateRectRgn", wt.HANDLE, *[ctypes.c_int] * 4)
point_in_region = bind(gdi, "PtInRegion", wt.BOOL, wt.HANDLE, ctypes.c_int, ctypes.c_int)
read_region = bind(gdi, "GetRegionData", wt.DWORD, wt.HANDLE, wt.DWORD, ctypes.c_void_p)
delete_object = bind(gdi, "DeleteObject", wt.BOOL, wt.HANDLE)
is_visible = bind(user, "IsWindowVisible", wt.BOOL, wt.HWND)
WINDOW_TITLE = "忆涟桌面工作台"
PAGE_LAYER = "YiLianDesktopPageWallpaper"


class MonitorInfo(ctypes.Structure):
    _fields_ = [("size", wt.DWORD), ("monitor", wt.RECT), ("work", wt.RECT), ("flags", wt.DWORD)]


def rect_values(rect):
    return [rect.left, rect.top, rect.right, rect.bottom]


def window_desktop(hwnd):
    pid = wt.DWORD()
    window_thread = get_pid(hwnd, ctypes.byref(pid))
    window_desktop_handle = get_thread_desktop(window_thread)
    desktop_name = ctypes.create_unicode_buffer(256)
    size = wt.DWORD()
    if window_desktop_handle:
        get_object_info(window_desktop_handle, 2, desktop_name, ctypes.sizeof(desktop_name), ctypes.byref(size))
    return {"pid": pid.value, "desktop": desktop_name.value}


def find_children(parent, class_name=None):
    child = find_child(parent, None, class_name, None)
    while child:
        yield child
        child = find_child(parent, child, class_name, None)


def owned_window(expected_pid, known_hwnd=None):
    if known_hwnd:
        candidates = [known_hwnd]
    else:
        candidates = [find_window(None, WINDOW_TITLE)]
        for parent_class in ("WorkerW", "Progman"):
            for parent in find_children(None, parent_class):
                if find_child(parent, None, "SHELLDLL_DefView", None):
                    candidates.extend(find_children(parent))
    for hwnd in filter(None, candidates):
        pid = wt.DWORD()
        get_pid(hwnd, ctypes.byref(pid))
        if pid.value == expected_pid:
            return hwnd
    raise SystemExit("No test-owned desktop workbench window.")


def inspect(hwnd, points):
    outer = wt.RECT()
    client = wt.POINT()
    monitor = MonitorInfo(size=ctypes.sizeof(MonitorInfo))
    get_monitor_info = bind(user, "GetMonitorInfoW", wt.BOOL, wt.HMONITOR, ctypes.POINTER(MonitorInfo))
    if not (get_rect(hwnd, ctypes.byref(outer)) and client_to_screen(hwnd, ctypes.byref(client))
            and get_monitor_info(get_monitor(hwnd, 2), ctypes.byref(monitor))):
        raise ctypes.WinError(ctypes.get_last_error())

    is_child = bool(get_style(hwnd, -16) & WS_CHILD)
    parent = get_parent(hwnd, 1) if is_child else None
    parent_class = ctypes.create_unicode_buffer(256)
    if parent:
        get_class(parent, parent_class, len(parent_class))
    icon_view = find_child(parent, None, "SHELLDLL_DefView", None) if parent else None
    page_layer = find_child(parent, None, PAGE_LAYER, None) if parent else None
    icon_below = False
    sibling = get_window(hwnd, 2)
    while sibling:
        if sibling == icon_view:
            icon_below = True
            break
        sibling = get_window(sibling, 2)
    foreground = get_foreground()
    foreground_class = ctypes.create_unicode_buffer(256)
    foreground_rect = wt.RECT()
    if foreground:
        get_class(foreground, foreground_class, len(foreground_class))
        get_rect(foreground, ctypes.byref(foreground_rect))

    region = create_region(0, 0, 0, 0)
    try:
        scale = get_dpi(hwnd) / 96
        region_type = get_region(hwnd, region)
        regions = []
        if region_type:
            size = read_region(region, 0, None)
            data = ctypes.create_string_buffer(size)
            if not read_region(region, size, data):
                raise ctypes.WinError(ctypes.get_last_error())
            # RGNDATAHEADER is followed by the non-overlapping RECTs in the region.
            header_size, _, count, _ = (wt.DWORD * 4).from_buffer(data)
            regions = [rect_values(rect) for rect in (wt.RECT * count).from_buffer(data, header_size)]
        hits = {
            key: bool(point_in_region(region, round(client.x + x * scale - outer.left),
                                      round(client.y + y * scale - outer.top)))
            for key, (x, y) in points.items()
        }
        window_from_point = bind(user, "WindowFromPoint", wt.HWND, wt.POINT)
        is_child_of = bind(user, "IsChild", wt.BOOL, wt.HWND, wt.HWND)
        recipients = {}
        chains = {}
        for key, (x, y) in points.items():
            at = window_from_point(wt.POINT(round(client.x + x * scale), round(client.y + y * scale)))
            cursor = at
            chain = chains[key] = []
            get_prop = bind(user, "GetPropW", wt.HANDLE, wt.HWND, wt.LPCWSTR)
            for _ in range(12):
                if not cursor:
                    break
                classbuf=ctypes.create_unicode_buffer(256)
                get_class(cursor,classbuf,len(classbuf))
                chain.append({"hwnd":cursor,"class":classbuf.value,"process":window_desktop(cursor)["pid"],
                              "ole":bool(get_prop(cursor,"OleDropTargetInterface"))})
                cursor=get_parent(cursor,1)
            if at and (at == hwnd or is_child_of(hwnd, at)):
                recipients[key] = "component"
            elif at and icon_view and (at == icon_view or is_child_of(icon_view, at)):
                recipients[key] = "icon-view"
            elif at and at == page_layer:
                recipients[key] = "page-wallpaper"
            else:
                recipients[key] = "other" if at else "none"
    finally:
        delete_object(region)
    return {
        "hwnd": hwnd, "parent": parent, "parentClass": parent_class.value, "child": is_child,
        "iconView": icon_view, "iconBelow": icon_below, "visible": bool(is_visible(hwnd)),
        "rect": rect_values(outer), "workArea": rect_values(monitor.work),
        "dpi": get_dpi(hwnd), "regionType": region_type, "regions": regions, "hits": hits,
        "recipients": recipients, "chains": chains,
        "foreground": {
            "hwnd": foreground, "class": foreground_class.value, "rect": rect_values(foreground_rect),
            **(window_desktop(foreground) if foreground else {}),
        },
        "desktop": name.value,
    }


def shell(register_private_shell=False, direct=False):
    callback_type = ctypes.WINFUNCTYPE(wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    default_proc = bind(user, "DefWindowProcW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)

    class WindowClass(ctypes.Structure):
        _fields_ = [
            ("style", wt.UINT), ("procedure", callback_type), ("class_extra", ctypes.c_int),
            ("window_extra", ctypes.c_int), ("instance", wt.HINSTANCE), ("icon", wt.HICON),
            ("cursor", wt.HANDLE), ("background", wt.HBRUSH), ("menu", wt.LPCWSTR), ("name", wt.LPCWSTR),
        ]

    instance = bind(kernel, "GetModuleHandleW", wt.HMODULE, wt.LPCWSTR)(None)
    register = bind(user, "RegisterClassW", wt.ATOM, ctypes.POINTER(WindowClass))
    create = bind(user, "CreateWindowExW", wt.HWND, wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                  *[ctypes.c_int] * 4, wt.HWND, wt.HMENU, wt.HINSTANCE, ctypes.c_void_p)
    metrics = bind(user, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
    set_property = bind(user, "SetPropW", wt.BOOL, wt.HWND, wt.LPCWSTR, wt.HANDLE)
    @callback_type
    def procedure(hwnd, message, wparam, lparam):
        if message == 0x805B:  # Read the fixture's native ListView painting on its owning thread.
            for name, (ink, crc) in sample_icon(user, gdi, bind, icon_list).items():
                set_property(hwnd, "YiLianInk-" + name, ink)
                set_property(hwnd, "YiLianCrc-" + name, crc + 1)
            return 1
        if message == 0x805A:  # WM_APP: raise the fixture's icon view on its owning Shell thread.
            view = find_child(hwnd, None, "SHELLDLL_DefView", None)
            if not view:
                return 0
            place = bind(user, "SetWindowPos", wt.BOOL, wt.HWND, wt.HWND, wt.INT, wt.INT, wt.INT, wt.INT, wt.UINT)
            moved = place(view, None, 0, 0, 0, 0, 0x13)  # NOACTIVATE | NOSIZE | NOMOVE, HWND_TOP
            return int(bool(moved) and find_child(hwnd, None, None, None) == view)
        if message == 0x007B:  # Track hand-off to the private Shell's WM_CONTEXTMENU.
            set_property(hwnd, "YiLianFixtureContextOwner", wparam)
            set_property(hwnd, "YiLianFixtureContextPoint", lparam & 0xffffffff)
            return 0
        return default_proc(hwnd, message, wparam, lparam)
    import runpy
    from pathlib import Path
    sample_icon = runpy.run_path(str(Path(__file__).with_name("desktop-fixture-icon-pixels.py")))["sample"]
    virtual_area = tuple(metrics(index) for index in (76, 77, 78, 79))

    def window(class_name, style, bounds, parent=None):
        definition = WindowClass(procedure=procedure, instance=instance, background=2, name=class_name)
        if not register(ctypes.byref(definition)):
            raise ctypes.WinError(ctypes.get_last_error())
        hwnd = create(0, class_name, "YiLian isolated desktop shell", style, *bounds, parent, None, instance, None)
        if not hwnd:
            raise ctypes.WinError(ctypes.get_last_error())
        return hwnd

    progman = window("Progman", WS_POPUP | WS_VISIBLE, virtual_area)
    worker = progman if direct else window("WorkerW", WS_POPUP | WS_VISIBLE, virtual_area)
    icons = window("SHELLDLL_DefView", WS_CHILD | WS_VISIBLE, (0, 0, *virtual_area[2:]), worker)
    controls = ctypes.WinDLL("comctl32")
    controls.InitCommonControls()
    icon_list = create(0, "SysListView32", "FolderView", WS_CHILD | WS_VISIBLE,
                       0, 0, *virtual_area[2:], icons, None, instance, None)
    # LVS_ICON with a single in-memory shell fixture item. No filesystem is involved.
    class ListItem(ctypes.Structure):
        _fields_ = [("mask", wt.UINT), ("item", ctypes.c_int), ("subitem", ctypes.c_int),
                    ("state", wt.UINT), ("stateMask", wt.UINT), ("text", wt.LPWSTR),
                    ("textLength", ctypes.c_int), ("image", ctypes.c_int), ("param", wt.LPARAM)]
    send = bind(user, "SendMessageW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    image_list = bind(controls, "ImageList_Create", wt.HANDLE, ctypes.c_int, ctypes.c_int,
                      wt.UINT, ctypes.c_int, ctypes.c_int)(32, 32, 0x21, 1, 1)
    icon = bind(user, "LoadIconW", wt.HICON, wt.HINSTANCE, ctypes.c_void_p)(None, 32516)
    add_icon = bind(controls, "ImageList_ReplaceIcon", ctypes.c_int, wt.HANDLE, ctypes.c_int, wt.HICON)
    if not image_list or not icon or add_icon(image_list, -1, icon) != 0:
        raise RuntimeError("Could not load the private Shell's fixture icon")
    send(icon_list, 0x1003, 0, image_list)  # LVM_SETIMAGELIST, LVSIL_NORMAL
    item = ListItem(mask=3, text="Fixture document", image=0)
    if not icon_list or send(icon_list, 0x104D, 0, ctypes.addressof(item)) != 0:
        raise RuntimeError("Could not create the private desktop icon fixture")
    # Leave clear space between the label and the menu opened near (230, 160) DIP.
    position = wt.POINT(virtual_area[2] // 7, virtual_area[3] * 3 // 4)
    send(icon_list, 0x1031, 0, ctypes.addressof(position))  # LVM_SETITEMPOSITION32
    label = wt.RECT(left=2)  # LVIR_LABEL for the one real list-view item.
    if not send(icon_list, 0x100E, 0, ctypes.addressof(label)):
        raise RuntimeError("Missing test icon label")
    center = wt.POINT((label.left + label.right) // 2, (label.top + label.bottom) // 2)
    if not client_to_screen(icon_list, ctypes.byref(center)):
        raise ctypes.WinError(ctypes.get_last_error())
    glyph = wt.RECT(left=1)  # LVIR_ICON
    if not send(icon_list, 0x100E, 0, ctypes.addressof(glyph)) or glyph.right <= glyph.left or glyph.bottom <= glyph.top:
        raise RuntimeError("Missing fixture native icon artwork")
    glyph_center = wt.POINT((glyph.left + glyph.right) // 2, (glyph.top + glyph.bottom) // 2)
    if not client_to_screen(icon_list, ctypes.byref(glyph_center)):
        raise ctypes.WinError(ctypes.get_last_error())
    if register_private_shell:
        get_shell = bind(user, "GetShellWindow", wt.HWND)
        if get_shell():
            raise RuntimeError("A Shell is already registered on this private desktop.")
        set_shell = bind(user, "SetShellWindow", wt.BOOL, wt.HWND)
        if not set_shell(progman) or get_shell() != progman:
            raise RuntimeError("Could not register the private fixture as the desktop Shell.")
    if not set_property(worker, "YiLianQaIconList", icon_list):
        raise RuntimeError("Could not identify this fixture's native icon list")
    print(json.dumps({"progman": progman, "worker": worker, "icons": icons, "iconList": icon_list,
                      "iconCenter": [center.x, center.y], "iconGlyphCenter": [glyph_center.x, glyph_center.y]}), flush=True)
    get_message = bind(user, "GetMessageW", wt.BOOL, ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT)
    dispatch = bind(user, "DispatchMessageW", wt.LPARAM, ctypes.POINTER(wt.MSG))
    message = wt.MSG()
    while get_message(ctypes.byref(message), None, 0, 0) > 0:
        dispatch(ctypes.byref(message))


def fullscreen():
    import tkinter as tk

    root = tk.Tk()
    root.title("YiLian workbench fullscreen fixture")
    root.overrideredirect(True)
    root.geometry(f"{root.winfo_screenwidth()}x{root.winfo_screenheight()}+0+0")
    root.update()
    hwnd = int(root.frame(), 16)
    root.lift()
    bind(user, "SetForegroundWindow", wt.BOOL, wt.HWND)(hwnd)
    root.update()
    foreground = bind(user, "GetForegroundWindow", wt.HWND)
    print("foreground" if foreground() == hwnd else "background", flush=True)
    root.after(30000, root.destroy)
    root.mainloop()

def activation_events():
    """Observe only the QA desktop's native foreground and focus changes."""
    hook_type = ctypes.WINFUNCTYPE(None, wt.HANDLE, wt.DWORD, wt.HWND, wt.LONG, wt.LONG, wt.DWORD, wt.DWORD)
    hook = bind(user, "SetWinEventHook", wt.HANDLE, wt.DWORD, wt.DWORD, wt.HMODULE, hook_type, wt.DWORD, wt.DWORD, wt.DWORD)
    def window_type(hwnd):
        cls = ctypes.create_unicode_buffer(128)
        get_class(hwnd, cls, len(cls))
        return cls.value
    @hook_type
    def on_event(_, event, hwnd, object_id, child_id, tid, timestamp):
        if not hwnd:
            return
        pid = wt.DWORD()
        get_pid(hwnd, ctypes.byref(pid))
        root = get_parent(hwnd, 2)
        print(json.dumps({"pid":pid.value, "event":event, "class":window_type(hwnd),
              "visible":bool(is_visible(hwnd)), "rootClass":window_type(root) if root else None,
              "rootVisible":bool(root and is_visible(root))}), flush=True)
    handles = [hook(code, code, None, on_event, 0, 0, 2) for code in (3,0x8005)]
    if not all(handles):
        raise ctypes.WinError(ctypes.get_last_error())
    print("ready", flush=True)
    message = wt.MSG()
    get_message=bind(user,"GetMessageW",wt.BOOL,ctypes.POINTER(wt.MSG),wt.HWND,wt.UINT,wt.UINT)
    dispatch=bind(user,"DispatchMessageW",wt.LPARAM,ctypes.POINTER(wt.MSG))
    while get_message(ctypes.byref(message),None,0,0)>0:
        dispatch(ctypes.byref(message))


def stage_fullscreen(pid):
    rail = owned_window(pid, find_window(None, "台前调度"))
    assert window_desktop(rail)["desktop"] == name.value and rail != owned_window(pid)
    screen = MonitorInfo(size=ctypes.sizeof(MonitorInfo))
    info = bind(user, "GetMonitorInfoW", wt.BOOL, wt.HMONITOR, ctypes.POINTER(MonitorInfo))
    assert info(get_monitor(rail, 2), ctypes.byref(screen))
    x, y, right, bottom = rect_values(screen.monitor)
    make = bind(user, "CreateWindowExW", wt.HWND, wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID)
    resize = bind(user, "SetWindowPos", wt.BOOL, wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT)
    front = bind(user, "SetForegroundWindow", wt.BOOL, wt.HWND)
    peek = bind(user, "PeekMessageW", wt.BOOL, ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT, wt.UINT)
    dispatch = bind(user, "DispatchMessageW", wt.LPARAM, ctypes.POINTER(wt.MSG))
    destroy = bind(user, "DestroyWindow", wt.BOOL, wt.HWND)
    results = []
    for cls in ("STATIC", "BUTTON"):
        app = make(0, cls, "Private fullscreen probe", WS_POPUP, x, y, 460, 300, None, None, None, None)
        assert app and window_desktop(app)["desktop"] == name.value
        try:
            for full in (False, True, False):
                width, height = (right-x, bottom-y) if full else (460, 300)
                assert resize(app, -1, x, y, width, height, 0x40)
                front(app)
                msg = wt.MSG()
                start = time.monotonic()
                delay = None
                while time.monotonic() - start < 0.85:
                    while peek(ctypes.byref(msg), None, 0, 0, 1):
                        dispatch(ctypes.byref(msg))
                    if bool(is_visible(rail)) != full and delay is None:
                        delay = round(1000 * (time.monotonic()-start))
                    time.sleep(0.012)
                area = wt.RECT()
                get_rect(rail, ctypes.byref(area))
                results.append(dict(kind=cls, fullscreen=full, visible=bool(is_visible(rail)),
                                    foreground=app == get_foreground(), stageFocused=rail == get_foreground(),
                                    panelWidth=area.right-area.left, transitionMs=delay))
        finally:
            destroy(app)
    print(json.dumps(results))


def app_switches(board):
    """Exercise only private-desktop HWNDs. Report foreground readback separately from Z order."""
    import time
    monitor = MonitorInfo(size=ctypes.sizeof(MonitorInfo))
    info = bind(user, "GetMonitorInfoW", wt.BOOL, wt.HMONITOR, ctypes.POINTER(MonitorInfo))
    if not info(get_monitor(board, 2), ctypes.byref(monitor)):
        raise ctypes.WinError(ctypes.get_last_error())
    x, y, right, bottom = rect_values(monitor.monitor)
    parent = get_parent(board, 1)
    assert window_desktop(parent)["desktop"] == name.value
    create = bind(user, "CreateWindowExW", wt.HWND, wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                  ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID)
    ordinary = create(0, "STATIC", "QA ordinary", 0x00CF0100, x+30,y+30,380,230,None,None,None,None)
    full = create(0, "STATIC", "QA fullscreen", WS_POPUP | 0x0100, x,y,right-x,bottom-y,None,None,None,None)
    if not full or not ordinary:
        raise ctypes.WinError(ctypes.get_last_error())
    assert all(window_desktop(hwnd)["desktop"] == name.value for hwnd in (board,ordinary,full))
    show = bind(user,"ShowWindow",wt.BOOL,wt.HWND,ctypes.c_int)
    place = bind(user,"SetWindowPos",wt.BOOL,wt.HWND,wt.HWND,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_int,wt.UINT)
    foreground = bind(user,"SetForegroundWindow",wt.BOOL,wt.HWND)
    probe = bind(user,"WindowFromPoint",wt.HWND,wt.POINT)
    peek = bind(user,"PeekMessageW",wt.BOOL,ctypes.POINTER(wt.MSG),wt.HWND,wt.UINT,wt.UINT,wt.UINT)
    dispatch = bind(user,"DispatchMessageW",wt.LPARAM,ctypes.POINTER(wt.MSG))
    callback_type = ctypes.WINFUNCTYPE(None,wt.HANDLE,wt.DWORD,wt.HWND,wt.LONG,wt.LONG,wt.DWORD,wt.DWORD)
    transitions, control_events = [], []
    @callback_type
    def record(_,event,hwnd,obj,child,tid,stamp):
        if obj == 0 and child == 0:
            if hwnd == board:
                transitions.append({"event":"show" if event == 0x8002 else "hide","time":stamp})
            elif hwnd in (ordinary,full):
                control_events.append(event)
    hook = bind(user,"SetWinEventHook",wt.HANDLE,wt.DWORD,wt.DWORD,wt.HMODULE,callback_type,wt.DWORD,wt.DWORD,wt.DWORD)
    observer = hook(0x8002,0x8003,None,record,window_desktop(board)["pid"],0,0)
    control = hook(0x8002,0x8003,None,record,window_desktop(full)["pid"],0,0)
    if not observer or not control:
        raise ctypes.WinError(ctypes.get_last_error())
    result={"monitor":rect_values(monitor.monitor),"stages":[],"hiddenSamples":0,"parentChanges":0,"events":transitions}
    msg=wt.MSG()
    try:
        for target,hwnd,cmd in [("normal",ordinary,1),("maximized",ordinary,3),
                                ("fullscreen",full,1),("normal",ordinary,9),("fullscreen",full,1),("desktop",parent,None)]:
            if hwnd != full:
                show(full, 0)
            if hwnd != ordinary:
                show(ordinary, 0)
            if cmd is not None:
                show(hwnd, cmd)
            if not place(hwnd,0 if hwnd == parent else -1,0,0,0,0,0x53):  # NOSIZE | NOMOVE | NOACTIVATE | SHOWWINDOW
                raise ctypes.WinError(ctypes.get_last_error())
            accepted=bool(foreground(hwnd))
            end=time.monotonic()+0.7
            samples=front_samples=0
            while time.monotonic() < end:
                while peek(ctypes.byref(msg),None,0,0,1):
                    dispatch(ctypes.byref(msg))
                result["hiddenSamples"] += int(not bool(get_style(board,-16) & WS_VISIBLE) or not is_visible(board))
                result["parentChanges"] += int(get_parent(board,1) != parent)
                front_samples += int(get_foreground() == hwnd)
                samples += 1
                time.sleep(0.012)
            rect=wt.RECT()
            get_rect(hwnd,ctypes.byref(rect))
            receiver=probe(wt.POINT((rect.left+rect.right)//2,(rect.top+rect.bottom)//2))
            # WindowFromPoint may skip a static fixture's client text; Z order is
            # independent of hit testing. Hidden apps are never occluders.
            siblings=list(find_children(None))
            above = (siblings.index(hwnd) < siblings.index(parent)) if hwnd != parent else (
                not is_visible(ordinary) and not is_visible(full))
            result["stages"].append({"target":target,"rect":rect_values(rect),"foregroundAccepted":accepted,
                "foregroundSamples":front_samples,"samples":samples,
                "onTop":above and bool(is_visible(hwnd)), "pointRecipientIsTarget":get_parent(receiver,2) == hwnd,
                "maximized":bool(get_style(hwnd,-16) & 0x01000000)})
    finally:
        unhook=bind(user,"UnhookWinEvent",wt.BOOL,wt.HANDLE)
        unhook(observer)
        unhook(control)
        destroy=bind(user,"DestroyWindow",wt.BOOL,wt.HWND)
        destroy(full)
        destroy(ordinary)
    result["fixtureShows"] = control_events.count(0x8002)
    result["fixtureHides"] = control_events.count(0x8003)
    print(json.dumps(result))


def post_middle_gesture(layer, origin, drag):
    """Post only to the private app's wallpaper, never synthesize system-wide mouse input."""
    recipient = bind(user, "WindowFromPoint", wt.HWND, wt.POINT)
    metrics = bind(user, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
    post = bind(user, "PostMessageW", wt.BOOL, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    end_x = origin.x + (metrics(68) + 24 if drag else 0)  # SM_CXDRAG
    for x in (origin.x, end_x):
        screen = wt.POINT(x, origin.y)
        if not client_to_screen(layer, ctypes.byref(screen)):
            raise ctypes.WinError(ctypes.get_last_error())
        assert recipient(screen) == layer, "Middle-button test requires exposed private wallpaper"
    events = [(0x0207, 0x0010, origin.x)]  # WM_MBUTTONDOWN, MK_MBUTTON
    if drag:
        events.append((0x0200, 0x0010, end_x))
    events.append((0x0208, 0, end_x))
    for message, flags, x in events:
        packed = ((origin.y & 0xffff) << 16) | (x & 0xffff)
        if not post(layer, message, flags, packed):
            raise ctypes.WinError(ctypes.get_last_error())
    return {"recipient": "page-wallpaper", "start": [origin.x, origin.y], "end": [end_x, origin.y],
            "messages": [hex(message) for message, _, _ in events]}


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "fullscreen"
    if mode == "shell":
        shell()
    elif mode in ("registered-shell", "registered-progman"):
        shell(register_private_shell=True, direct=mode == "registered-progman")
    elif mode == "activation-events":
        activation_events()
    elif mode == "fullscreen":
        fullscreen()
    elif mode == "stage-target":
        create = bind(user, "CreateWindowExW", wt.HWND, wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                      ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID)
        target = create(0, "STATIC", "Stage QA", 0x00CF0000, 560, 170, 360, 240, None, None, None, None)
        assert target and window_desktop(target)["desktop"] == name.value
        bind(user, "ShowWindow", wt.BOOL, wt.HWND, ctypes.c_int)(target, 4)
        message = wt.MSG()
        read = bind(user, "GetMessageW", wt.BOOL, ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT)
        while read(ctypes.byref(message), None, 0, 0) > 0:
            user.DispatchMessageW(ctypes.byref(message))
    elif mode == "stage-state":
        target = find_window("STATIC", "Stage QA")
        order=list(find_children(None))
        shell=find_window("WorkerW",None)
        print(json.dumps({"visible": bool(target and is_visible(target)), "foreground":bool(target and get_foreground() == target),
                          "aboveShell":bool(target and shell and order.index(target)<order.index(shell)) ,
                          "minimized":bool(target and bind(user,"IsIconic",wt.BOOL,wt.HWND)(target))}))
    elif mode == "check-board":
        pid, old = int(sys.argv[2]), int(sys.argv[3])
        valid = bind(user, "IsWindow", wt.BOOL, wt.HWND)
        old_valid = bool(valid(old) and window_desktop(old)["pid"] == pid)
        try:
            board = owned_window(pid)
        except SystemExit:
            board = None
        print(json.dumps({"board":board,"oldValid":old_valid,
            "parent":get_parent(board or (old if old_valid else None),1),
            "visible":bool(board and is_visible(board))}))
    elif mode == "stage-fullscreen":
        stage_fullscreen(int(sys.argv[2]))
    elif mode == "app-switches":
        app_switches(owned_window(int(sys.argv[2]), int(sys.argv[3])))
    elif mode == "work-window":
        expected_pid, title = int(sys.argv[2]), sys.argv[3]
        matches = []
        get_text = bind(user, "GetWindowTextW", ctypes.c_int, wt.HWND, wt.LPWSTR, ctypes.c_int)
        iconic = bind(user, "IsIconic", wt.BOOL, wt.HWND)
        for hwnd in find_children(None):
            identity = window_desktop(hwnd)
            if identity["pid"] != expected_pid or identity["desktop"] != name.value:
                continue
            text = ctypes.create_unicode_buffer(256)
            get_text(hwnd, text, len(text))
            if text.value == title:
                matches.append(dict(hwnd=hwnd, desktop=name.value, visible=bool(is_visible(hwnd)),
                    minimized=bool(iconic(hwnd)), child=bool(get_style(hwnd, -16) & WS_CHILD),
                    toolWindow=bool(get_style(hwnd, -20) & 0x80), owner=get_window(hwnd, 4)))
        print(json.dumps(matches))
    elif mode == "state":
        known_hwnd = int(sys.argv[4]) if len(sys.argv) > 4 else None
        hwnd = owned_window(int(sys.argv[2]), known_hwnd)
        print(json.dumps(inspect(hwnd, json.loads(sys.argv[3]))))
    elif mode in ("fixture-icon-pixels", "fixture-show-desktop", "fixture-icon-region", "fixture-orphan-icons"):
        worker = int(sys.argv[2])
        send = bind(user, "SendMessageW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
        get = bind(user, "GetPropW", wt.HANDLE, wt.HWND, wt.LPCWSTR)
        # Only the registered test process sets this property for the Shell window.
        icon_view = find_child(worker, None, "SHELLDLL_DefView", None)
        icon_list = find_child(icon_view, None, "SysListView32", None) if icon_view else None
        if (not icon_list or not window_desktop(worker)["desktop"].startswith("YiLianWorkbenchQA-")
                or get(worker, "YiLianQaIconList") != icon_list):
            raise SystemExit("Private Shell fixture does not own this ListView")
        if mode == "fixture-orphan-icons":
            # This short-lived test process owns the marker and exits without a watcher.
            owner = bind(kernel, "GetCurrentProcessId", wt.DWORD)()
            marker = bind(user, "SetPropW", wt.BOOL, wt.HWND, wt.LPCWSTR, wt.HANDLE)
            clip = bind(user, "SetWindowRgn", ctypes.c_int, wt.HWND, wt.HANDLE, wt.BOOL)
            if not marker(icon_list, "YiLianQianYan.DesktopIconRegion", (owner << 16) | 1):
                raise ctypes.WinError(ctypes.get_last_error())
            if not clip(icon_list, create_region(0, 0, 0, 0), True):
                raise ctypes.WinError(ctypes.get_last_error())
            print(json.dumps(dict(orphan=True)))
            raise SystemExit(0)
        if mode == "fixture-icon-region":
            area = create_region(0, 0, 0, 0)
            try:
                region_type = get_region(icon_list, area)
                screen_to_client = bind(user, "ScreenToClient", wt.BOOL, wt.HWND, ctypes.POINTER(wt.POINT))
                pt = wt.POINT(int(sys.argv[3]), int(sys.argv[4]))
                if not screen_to_client(icon_list, ctypes.byref(pt)):
                    raise ctypes.WinError(ctypes.get_last_error())
                print(json.dumps(dict(region=region_type, clipped=bool(region_type and not point_in_region(area, pt.x, pt.y)),
                    owner=bool(get(icon_list,"YiLianQianYan.DesktopIconRegion")),
                    count=send(icon_list,0x1004,0,0))))
            finally:
                delete_object(area)
            raise SystemExit(0)
        if mode == "fixture-show-desktop":
            place = bind(user, "SetWindowPos", wt.BOOL, wt.HWND, wt.HWND, wt.INT, wt.INT, wt.INT, wt.INT, wt.UINT)
            if not place(worker,None,0,0,0,0,0x53):  # SHOW without activation on this private desktop
                raise ctypes.WinError(ctypes.get_last_error())
            print(json.dumps({"worker":worker}))
            sys.exit(0)
        if not send(worker,0x805B,0,0):
            raise SystemExit("Private Shell fixture did not publish its paint sample")
        print(json.dumps({"visible": bool(is_visible(icon_list)), "hwnd": icon_list,
                          "parts": {p: {"ink": get(worker, "YiLianInk-" + p),
                                        "crc32": get(worker, "YiLianCrc-" + p)-1} for p in ("glyph","label")}}))
    elif mode == "page-layer":
        worker = next((candidate for candidate in find_children(None, "WorkerW")
                       if find_child(candidate, None, "SHELLDLL_DefView", None)), None)
        siblings = list(find_children(worker)) if worker else []
        layer = find_child(worker, None, PAGE_LAYER, None) if worker else None
        icons = find_child(worker, None, "SHELLDLL_DefView", None) if worker else None
        grid = find_child(icons, None, "SysListView32", None) if icons else None
        send = bind(user, "SendMessageW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
        get_prop = bind(user, "GetPropW", wt.HANDLE, wt.HWND, wt.LPCWSTR)
        owner = get_prop(icons, "YiLianFixtureContextOwner") if icons else None
        packed = (get_prop(icons, "YiLianFixtureContextPoint") or 0) if icons else 0
        print(json.dumps({"layer": layer, "siblings": siblings, "visible": bool(layer and is_visible(layer)),
                          "contextOwner": owner, "contextPoint": [ctypes.c_short(packed & 0xffff).value,
                          ctypes.c_short(packed >> 16).value] if owner else None,
                          "iconListVisible": bool(grid and is_visible(grid)),
                          "iconCount": send(grid, 0x1004, 0, 0) if grid else 0}))
    elif mode in ("page-context-menu", "page-left-down", "page-wheel", "page-middle-click", "page-middle-drag"):
        board = owned_window(int(sys.argv[2]))
        parent = get_parent(board, 1)
        layer = find_child(parent, None, PAGE_LAYER, None)
        if not layer or window_desktop(layer) != window_desktop(board):
            raise SystemExit("No page layer owned by this private desktop widget")
        scale = get_dpi(board) / 96
        point = wt.POINT(round(float(sys.argv[3]) * scale), round(float(sys.argv[4]) * scale))
        if mode in ("page-middle-click", "page-middle-drag"):
            print(json.dumps(post_middle_gesture(layer, point, mode == "page-middle-drag")))
            sys.exit(0)
        post = bind(user, "PostMessageW", wt.BOOL, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
        is_menu = mode == "page-context-menu"
        is_wheel = mode == "page-wheel"
        if (is_menu or is_wheel) and not client_to_screen(board, ctypes.byref(point)):
            raise ctypes.WinError(ctypes.get_last_error())
        packed = ((point.y & 0xffff) << 16) | (point.x & 0xffff)
        message = 0x007b if is_menu else 0x0201
        flags = layer if is_menu else 1
        if is_wheel:
            message = 0x020a
            modifiers = {"plain": 0, "shift": 0x0004, "ctrl": 0x0008, "ctrl-shift": 0x000c}
            flags = ((int(sys.argv[5]) & 0xffff) << 16) | modifiers[sys.argv[6]]
        timing = {}
        if is_menu and len(sys.argv) == 7:
            # Measure the desktop recipient change at the previously measured menu center.
            probe = wt.POINT(point.x + round(float(sys.argv[5]) * scale), point.y + round(float(sys.argv[6]) * scale))
            recipient = bind(user, "WindowFromPoint", wt.HWND, wt.POINT)
            is_child = bind(user, "IsChild", wt.BOOL, wt.HWND, wt.HWND)
            assert recipient(probe) == layer, "Menu test starts on exposed private wallpaper"
            timing["probe"] = [probe.x, probe.y]
        posted_ms = time.time_ns() / 1_000_000
        started = time.perf_counter()
        if not post(layer, message, flags, packed):
            raise ctypes.WinError(ctypes.get_last_error())
        if timing:
            while True:
                hit = recipient(probe)
                if hit == board or is_child(board, hit):
                    timing["regionMs"] = round(1000 * (time.perf_counter() - started), 1)
                    break
                if time.perf_counter() - started > 5:
                    raise TimeoutError("The menu did not acquire its private click region")
                time.sleep(.001)
        print(json.dumps({"message": {0x007b: "WM_CONTEXTMENU", 0x0201: "WM_LBUTTONDOWN", 0x020a: "WM_MOUSEWHEEL"}[message],
                          "point": [point.x, point.y], "postedAtMs": posted_ms, **timing}))
    else:
        raise SystemExit("Unknown workbench QA operation.")
