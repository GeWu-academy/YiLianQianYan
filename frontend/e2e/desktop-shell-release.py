"""Launch or inspect the production desktop-shell smoke test on a private Win32 desktop."""
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import runpy
import shutil
import sys


def windows(pid, action=None, handle=None, *bounds):
    user = ctypes.WinDLL("user32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)

    def bind(library, name, return_type, *args):
        fn = getattr(library, name)
        fn.restype, fn.argtypes = return_type, args
        return fn

    desktop = bind(user, "GetThreadDesktop", wintypes.HANDLE, wintypes.DWORD)(
        bind(kernel, "GetCurrentThreadId", wintypes.DWORD)()
    )
    name = ctypes.create_unicode_buffer(256)
    assert bind(user, "GetUserObjectInformationW", wintypes.BOOL, wintypes.HANDLE,
                ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))(
        desktop, 2, name, ctypes.sizeof(name), ctypes.byref(wintypes.DWORD()))
    if not name.value.startswith("YiLianWorkbenchQA-"):
        raise RuntimeError("The test requires its own non-interactive Win32 desktop.")
    bind(user, "SetThreadDpiAwarenessContext", wintypes.HANDLE, wintypes.HANDLE)(ctypes.c_void_p(-4))

    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    owner = bind(user, "GetWindowThreadProcessId", wintypes.DWORD, wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
    window_class = bind(user, "GetClassNameW", ctypes.c_int, wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
    title = bind(user, "GetWindowTextW", ctypes.c_int, wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
    visible = bind(user, "IsWindowVisible", wintypes.BOOL, wintypes.HWND)
    minimized = bind(user, "IsIconic", wintypes.BOOL, wintypes.HWND)
    style = bind(user, "GetWindowLongW", wintypes.LONG, wintypes.HWND, ctypes.c_int)
    parent_window = bind(user, "GetWindow", wintypes.HWND, wintypes.HWND, wintypes.UINT)
    class GuiThreadInfo(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("flags", wintypes.DWORD),
                    *((key, wintypes.HWND) for key in
                      ("active", "focus", "capture", "menu", "move", "caret")),
                    ("caret_rect", wintypes.RECT)]

    gui_info = bind(user, "GetGUIThreadInfo", wintypes.BOOL, wintypes.DWORD, ctypes.POINTER(GuiThreadInfo))
    ancestor = bind(user, "GetAncestor", wintypes.HWND, wintypes.HWND, wintypes.UINT)
    class Placement(ctypes.Structure):
        _fields_ = [("length", wintypes.UINT), ("flags", wintypes.UINT), ("show", wintypes.UINT),
                    ("minimum", wintypes.POINT), ("maximum", wintypes.POINT), ("normal", wintypes.RECT)]
    class Monitor(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("screen", wintypes.RECT), ("work", wintypes.RECT),
                    ("flags", wintypes.DWORD)]
    placement = bind(user, "GetWindowPlacement", wintypes.BOOL, wintypes.HWND, ctypes.POINTER(Placement))
    monitor_for = bind(user, "MonitorFromWindow", wintypes.HANDLE, wintypes.HWND, wintypes.DWORD)
    info = bind(user, "GetMonitorInfoW", wintypes.BOOL, wintypes.HANDLE, ctypes.POINTER(Monitor))
    zoom = bind(user, "IsZoomed", wintypes.BOOL, wintypes.HWND)
    def edges(rect):
        return [rect.left, rect.top, rect.right, rect.bottom]
    rows = []

    @callback_type
    def collect(hwnd, _):
        window_pid = wintypes.DWORD()
        thread = owner(hwnd, ctypes.byref(window_pid))
        if window_pid.value == pid:
            cls = ctypes.create_unicode_buffer(64)
            window_class(hwnd, cls, len(cls))
            if cls.value == "Tauri Window":
                caption = ctypes.create_unicode_buffer(512)
                title(hwnd, caption, len(caption))
                gui = GuiThreadInfo()
                gui.size = ctypes.sizeof(gui)
                have_gui = bool(gui_info(thread, ctypes.byref(gui)))
                pos = Placement(length=ctypes.sizeof(Placement))
                monitor = Monitor(size=ctypes.sizeof(Monitor))
                placed = placement(hwnd, ctypes.byref(pos))
                found = info(monitor_for(hwnd, 2), ctypes.byref(monitor))
                rows.append(dict(hwnd=hwnd, title=caption.value, visible=bool(visible(hwnd)),
                                 maximized=bool(zoom(hwnd)), normal=edges(pos.normal) if placed else None,
                                 monitor=edges(monitor.screen) if found else None, work=edges(monitor.work) if found else None,
                                 active=gui.active == hwnd if have_gui else None,
                                 keyboardFocus=bool(gui.focus and ancestor(gui.focus, 2) == hwnd) if have_gui else None,
                                 minimized=bool(minimized(hwnd)), child=bool(style(hwnd, -16) & 0x40000000),
                                 toolWindow=bool(style(hwnd, -20) & 0x80), owner=parent_window(hwnd, 4)))
        return True

    bind(user, "EnumWindows", wintypes.BOOL, callback_type, wintypes.LPARAM)(collect, 0)
    if action:
        if handle not in [row["hwnd"] for row in rows]:
            raise RuntimeError("Target window must belong to the test process and private desktop.")
        if action == "place":
            assert len(bounds) == 4
            assert bind(user, "SetWindowPos", wintypes.BOOL, wintypes.HWND, wintypes.HWND,
                        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT)(
                            handle, None, *bounds, 0x0014)
        else:
            commands = {"minimize": 0xF020, "maximize": 0xF030, "restore": 0xF120, "close": 0xF060}
            assert bind(user, "PostMessageW", wintypes.BOOL, wintypes.HWND, wintypes.UINT,
                        wintypes.WPARAM, wintypes.LPARAM)(handle, 0x0112, commands[action], 0)
    return {"desktop": name.value, "pid": pid, "windows": rows}


if __name__ == "__main__":
    if sys.argv[1] == "launch":
        executable = Path(sys.argv[2]).resolve(strict=True)
        evidence = Path(sys.argv[3]).resolve()
        node = shutil.which("node")
        if not node:
            raise SystemExit("Node is required.")
        launch = runpy.run_path(str(Path(__file__).with_name("desktop-workbench-isolated.py")))["run_on_private_desktop"]
        sys.exit(launch([node, str(Path(__file__).with_name("desktop-shell-release.mjs").resolve()),
                         str(executable), str(evidence)]))
    print(json.dumps(windows(int(sys.argv[1]), *(sys.argv[2:3]), *(int(arg) for arg in sys.argv[3:]))))
