"""Exercise transient Explorer host visibility and sibling reordering in the private release fixture."""
import ctypes
from ctypes import wintypes as wt
import json
from pathlib import Path
import runpy
import sys
import time

fixture = runpy.run_path(str(Path(__file__).with_name("desktop-workbench-window.py")))
pid, board, host = map(int, sys.argv[1:])
assert board == fixture["owned_window"](pid, board)
assert host == fixture["get_parent"](board, 1)
assert fixture["window_desktop"](host)["desktop"] == fixture["name"].value
icons = fixture["find_child"](host, None, "SHELLDLL_DefView", None)
assert icons
user = fixture["user"]
bind = fixture["bind"]
is_visible = fixture["is_visible"]
place = bind(user, "SetWindowPos", wt.BOOL, wt.HWND, wt.HWND, wt.INT, wt.INT, wt.INT, wt.INT, wt.UINT)
send = bind(user, "SendMessageTimeoutW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM,
            wt.UINT, wt.UINT, ctypes.POINTER(ctypes.c_size_t))


def message(hwnd, code):
    result = ctypes.c_size_t()
    if not send(hwnd, code, 0, 0, 2, 3000, ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())
    return result.value


def display_host(show):
    # Preserve focus, rectangle and Z order when changing only the host's visibility.
    if not place(host, None, 0, 0, 0, 0, 0x17 | (0x40 if show else 0x80)):
        raise ctypes.WinError(ctypes.get_last_error())


def visibility():
    return {
        "ownStyleVisible": bool(fixture["get_style"](board, -16) & fixture["WS_VISIBLE"]),
        "effectiveVisible": bool(is_visible(board)),
        "hostVisible": bool(is_visible(host)),
    }


def above_icons():
    siblings = list(fixture["find_children"](host))
    return siblings.index(board) < siblings.index(icons)


before = visibility()
assert before["effectiveVisible"] and above_icons()
try:
    display_host(False)
    message(board, 0x001A)  # Run the product's system-change sync while Explorer is hidden.
    time.sleep(0.8)
    hidden = visibility()
finally:
    display_host(True)
restored = visibility()
time.sleep(0.35)
stable = visibility()

# Trigger a real Shell-side SetWindowPos. Recovery below must precede any explicit refresh.
start = time.monotonic()
assert message(host, 0x805A)
immediate = above_icons()
while not above_icons() and time.monotonic() - start < 3:
    time.sleep(0.012)
automatic = above_icons()
print(json.dumps({
    "host": host, "board": board, "iconView": icons,
    "before": before, "duringHostHide": hidden, "afterHostShow": restored, "afterHostShow350ms": stable,
    "keptOwnVisibility": hidden["ownStyleVisible"] and not hidden["effectiveVisible"]
                         and restored["effectiveVisible"] and stable["effectiveVisible"],
    "immediatelyAboveRaisedIcons": immediate, "repairedWithoutExplicitRefresh": automatic,
    "observedRepairMs": round((time.monotonic() - start) * 1000),
    "sameParent": fixture["get_parent"](board, 1) == host,
}))
