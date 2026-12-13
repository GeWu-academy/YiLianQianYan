"""Measure the synthetic ListView item's own paint output. Invoked on its private Shell UI thread."""
import ctypes
from ctypes import wintypes as wt
import zlib


def sample(user, gdi, bind, hwnd):
    dc = bind(user, "GetDC", wt.HDC, wt.HWND)(hwnd)
    mem = bind(gdi, "CreateCompatibleDC", wt.HDC, wt.HDC)(dc)
    size = wt.RECT()
    bind(user, "GetClientRect", wt.BOOL, wt.HWND, ctypes.POINTER(wt.RECT))(hwnd, ctypes.byref(size))
    bitmap = bind(gdi, "CreateCompatibleBitmap", wt.HBITMAP, wt.HDC, ctypes.c_int, ctypes.c_int)(dc, size.right, size.bottom)
    select = bind(gdi, "SelectObject", wt.HGDIOBJ, wt.HDC, wt.HGDIOBJ)
    prev = select(mem, bitmap)
    send = bind(user, "SendMessageW", wt.LPARAM, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    pixel = bind(gdi, "GetPixel", wt.DWORD, wt.HDC, ctypes.c_int, ctypes.c_int)
    try:
        send(hwnd, 0x318, mem, 0x0C)  # WM_PRINTCLIENT to private bitmap: PRF_CLIENT | PRF_ERASEBKGND.
        result = {}
        for name, part in (("glyph", 1), ("label", 2)):
            rect = wt.RECT(left=part)
            if not send(hwnd, 0x100e, 0, ctypes.addressof(rect)):
                raise RuntimeError("Private ListView lost its fixture item")
            colors = [pixel(mem, x, y) for y in range(rect.top, rect.bottom) for x in range(rect.left, rect.right)]
            baseline = max(set(colors), key=colors.count)
            ink = sum(value != baseline for value in colors)
            if ink < 5 or 0xFFFFFFFF in colors:
                raise RuntimeError("Private ListView did not paint its " + name)
            crc = zlib.crc32(b"".join(value.to_bytes(4, "little") for value in colors))
            result[name] = (ink, crc)
        return result
    finally:
        select(mem, prev)
        bind(gdi, "DeleteObject", wt.BOOL, wt.HGDIOBJ)(bitmap)
        bind(gdi, "DeleteDC", wt.BOOL, wt.HDC)(mem)
        bind(user, "ReleaseDC", ctypes.c_int, wt.HWND, wt.HDC)(hwnd, dc)
