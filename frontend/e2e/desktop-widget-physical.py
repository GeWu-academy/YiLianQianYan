"""Read physical Explorer and test-owned HWND state without sending desktop input."""
import ctypes as c
from ctypes import wintypes as w
import json
from pathlib import Path
import runpy
import sys

native = runpy.run_path(str(Path(__file__).with_name("desktop-cards-show-desktop.py")))
bind, u = native["bind"], native["u"]
u.SetProcessDpiAwarenessContext(c.c_void_p(-4))
get_class, owner = native["window_class"], native["owner"]
shell = native["shell_window"]()
shell_pid = owner(shell) if shell else None
hosts = []

@native["CALLBACK"]
def top(hwnd, _):
    if owner(hwnd) == shell_pid and get_class(hwnd) in ("WorkerW", "Progman"):
        view = native["find_child"](hwnd, None, "SHELLDLL_DefView", None)
        if view and native["window_visible"](hwnd) and native["window_visible"](view):
            hosts.append((hwnd, view))
    return True

native["enumerate_windows"](top, 0)
front = native["foreground"]()
result = {"explorer":bool(shell_pid and hosts),"foreground":front,
          "foregroundPID":owner(front) if front else None}
class LastInput(c.Structure):
    _fields_=[("size",w.UINT),("tick",w.DWORD)]
last=LastInput(c.sizeof(LastInput),0)
if bind(u,"GetLastInputInfo",w.BOOL,c.POINTER(LastInput))(c.byref(last)):
    now=bind(c.windll.kernel32,"GetTickCount",w.DWORD)()
    result["idleMs"]=(now-last.tick)&0xffffffff
if len(sys.argv) > 1:
    pid = int(sys.argv[1])
    if front and owner(front) == pid:
        root = native["get_root"](front,2)
        result["focusedTestWindow"] = {"hwnd":front,"class":get_class(front),"visible":bool(native["window_visible"](front)),
            "rootClass":get_class(root) if root else None,"rootOwner":owner(root) if root else None,"parent":native["get_parent"](front)}
    windows = []
    @native["CALLBACK"]
    def owned(hwnd, _):
        if owner(hwnd) == pid and get_class(hwnd) == "Tauri Window":
            windows.append({"visible":bool(native["window_visible"](hwnd)),"hwnd":hwnd})
        return True
    native["enumerate_windows"](owned, 0)
    result["ordinaryWindows"] = windows
    try:
        board, parent, _ = native["desktop_host"](pid)
    except RuntimeError:
        result["attached"] = False
    else:
        cloak = w.DWORD(0)
        hr = bind(c.windll.dwmapi,"DwmGetWindowAttribute",c.c_long,w.HWND,w.DWORD,c.c_void_p,w.DWORD)(
            board,14,c.byref(cloak),c.sizeof(cloak))
        result.update(attached=True, parentClass=get_class(parent), parentExplorerPID=owner(parent),
            directlyAttached=native["get_parent"](board)==parent,visible=bool(native["window_visible"](board))
            and not native["is_iconic"](board),cloaked=bool(cloak.value) if hr==0 else None)
        if len(sys.argv) > 2:
            samples=json.loads(sys.argv[2])
            rect,origin=w.RECT(),w.POINT()
            assert native["window_rect"](board,c.byref(rect))
            assert bind(u,"ClientToScreen",w.BOOL,w.HWND,c.POINTER(w.POINT))(board,c.byref(origin))
            region=native["create_region"](0,0,0,0)
            try:
                result["regionType"]=native["get_region"](board,region)
                if result["regionType"] in (2,3):
                    result["domCentersInNativeRegion"]={name:bool(native["in_region"](region,
                        origin.x-rect.left+round(x*samples["scale"]),origin.y-rect.top+round(y*samples["scale"])))
                        for name,(x,y) in samples["points"].items()}
            finally:
                native["delete_object"](region)
print(json.dumps(result))
