"""Exercise only the two test executables on the non-interactive Win32 desktop."""
import ctypes as C
from ctypes import wintypes as W
import json
import sys
import time
from pathlib import Path
from PIL import ImageGrab

u=C.WinDLL("user32",use_last_error=True)
k=C.WinDLL("kernel32",use_last_error=True)
def bind(lib,name,result,*args):
    fn=getattr(lib,name); fn.restype=result; fn.argtypes=args; return fn
CALL=C.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM)
desktop=bind(u,"GetThreadDesktop",W.HANDLE,W.DWORD)(k.GetCurrentThreadId())
name=C.create_unicode_buffer(128)
if not bind(u,"GetUserObjectInformationW",W.BOOL,W.HANDLE,C.c_int,W.LPVOID,W.DWORD,C.POINTER(W.DWORD))(desktop,2,name,C.sizeof(name),C.byref(W.DWORD())) or not name.value.startswith("YiLianWorkbenchQA-"):
    raise SystemExit("Requires the private test desktop")
bind(u,"SetThreadDpiAwarenessContext",W.HANDLE,W.HANDLE)(C.c_void_p(-4))
pid=int(sys.argv[2])
mode=sys.argv[1]
target_modes=("picture","typing","button","toggle","placement","docked","target-minimize","target-hide","isolated-check","isolated-toggle","isolated-close")
file_name="yilian-software-fixture.exe" if mode in target_modes else "yilian-native-browser-fixture.exe"
ph=bind(k,"OpenProcess",W.HANDLE,W.DWORD,W.BOOL,W.DWORD)(0x1000,False,pid)
buffer=C.create_unicode_buffer(32768); n=W.DWORD(len(buffer))
assert ph and bind(k,"QueryFullProcessImageNameW",W.BOOL,W.HANDLE,W.DWORD,W.LPWSTR,C.POINTER(W.DWORD))(ph,0,buffer,C.byref(n))
assert Path(buffer.value).name==file_name
k.CloseHandle.argtypes=[W.HANDLE]; k.CloseHandle(ph)
def owner(h):
    result=W.DWORD()
    bind(u,"GetWindowThreadProcessId",W.DWORD,W.HWND,C.POINTER(W.DWORD))(h,C.byref(result))
    return result.value
def cls(h):
    text=C.create_unicode_buffer(128)
    bind(u,"GetClassNameW",C.c_int,W.HWND,W.LPWSTR,C.c_int)(h,text,128)
    return text.value
def windows(parent=None):
    out=[]
    callback=CALL(lambda h,_:out.append(h) is None)
    if parent: bind(u,"EnumChildWindows",W.BOOL,W.HWND,CALL,W.LPARAM)(parent,callback,0)
    else: bind(u,"EnumWindows",W.BOOL,CALL,W.LPARAM)(callback,0)
    return [h for h in out if owner(h)==pid]
def find(window_class):
    until=time.monotonic()+10
    while time.monotonic()<until:
        for h in windows():
            if cls(h)==window_class: return h
        time.sleep(.1)
    raise RuntimeError("Missing owned "+window_class)
post=bind(u,"PostMessageW",W.BOOL,W.HWND,W.UINT,W.WPARAM,W.LPARAM)
send=bind(u,"SendMessageTimeoutW",W.LPARAM,W.HWND,W.UINT,W.WPARAM,W.LPARAM,W.UINT,W.UINT,C.POINTER(C.c_size_t))
def message(h,m,w,l):
    result=C.c_size_t()
    assert owner(h)==pid and send(h,m,w,l,2,2500,C.byref(result))
    return result.value
if mode=="picker":
    h=find("#32770")
    control_id=bind(u,"GetDlgCtrlID",C.c_int,W.HWND)
    controls=windows(h)
    combo=next((x for x in controls if control_id(x)==1148),None)
    if not combo:
        raise RuntimeError("Missing filename field: "+str([(cls(x),control_id(x)) for x in controls]))
    edit=combo if cls(combo)=="Edit" else next(x for x in windows(combo) if cls(x)=="Edit")
    submit=next(x for x in controls if cls(x)=="Button" and control_id(x)==1)
    known_file=Path(sys.argv[3]).resolve(strict=True)
    def set_filename(value):
        path=C.create_unicode_buffer(value)
        message(edit,0x000c,0,C.addressof(path))
        check=C.create_unicode_buffer(len(path))
        message(edit,0x000d,len(check),C.addressof(check))
        assert check.value==path.value
    def caption(x):
        data=C.create_unicode_buffer(512)
        message(x,0x000d,len(data),C.addressof(data))
        return data.value
    set_filename(str(known_file.parent)+"\\")
    assert post(submit,0x00f5,0,0)
    deadline=time.monotonic()+8
    while time.monotonic()<deadline:
        if any(str(known_file.parent).casefold() in caption(x).casefold() for x in windows(h) if cls(x)=="ToolbarWindow32"): break
        time.sleep(.1)
    set_filename(known_file.name)
    active=bind(u,"IsWindowEnabled",W.BOOL,W.HWND)
    deadline=time.monotonic()+8
    while not active(submit) and time.monotonic()<deadline:
        time.sleep(.1)
    assert active(submit),"File picker did not enable Open"
    assert post(submit,0x00f5,0,0)
    exists=bind(u,"IsWindow",W.BOOL,W.HWND)
    while exists(h) and time.monotonic()<deadline:
        time.sleep(.1)
    assert not exists(h),"The native file picker did not complete"
elif mode in target_modes:
    h=int(sys.argv[3])
    if mode.startswith("isolated-"):
        # Only the launched test target in this run's separate desktop.
        assert Path(buffer.value).resolve()==Path(sys.argv[4]).resolve()
        import hashlib
        fixture=Path(sys.argv[5])
        assert fixture.name.startswith("yilian-software-native-") and fixture.parent.name.startswith("yilian-owned-mount-")
        opened=bind(u,"OpenDesktopW",W.HANDLE,W.LPCWSTR,W.DWORD,W.BOOL,W.DWORD)
        hidden=None
        for prefix in ("\\\\?\\",""):
            key=hashlib.sha256((prefix+str(fixture/"data")).encode("utf8")).hexdigest()
            hidden=opened("YiLian-"+key,0,False,0xc3)
            if hidden: break
        isolated_name=C.create_unicode_buffer(128)
        assert hidden and hidden!=desktop and u.GetUserObjectInformationW(hidden,2,isolated_name,C.sizeof(isolated_name),C.byref(W.DWORD()))
        assert isolated_name.value.startswith("YiLian-") and isolated_name.value!=name.value
        assert h not in windows()
        assert bind(u,"SetThreadDesktop",W.BOOL,W.HANDLE)(hidden)
        assert h in windows() and cls(h)=="YiLianSoftwareOwnedFixture"
        if mode=="isolated-close":
            assert post(h,0x0010,0,0)
            exists=bind(u,"IsWindow",W.BOOL,W.HWND)
            deadline=time.monotonic()+3
            while exists(h) and time.monotonic()<deadline: time.sleep(.04)
            assert not exists(h)
        elif mode=="isolated-toggle":
            checkbox=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,304)
            before=message(checkbox,0x00f0,0,0)
            message(checkbox,0x00f5,0,0)
            assert message(checkbox,0x00f0,0,0)!=before
        checked=None
        if mode=="isolated-check":
            checkbox=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,304)
            assert checkbox
            checked=message(checkbox,0x00f0,0,0)
        print(json.dumps(dict(main=name.value,isolated=isolated_name.value,hwnd=str(h),pid=pid,checked=checked,
            absent_on_host=True,present_on_isolated=True,closed=mode=="isolated-close")))
    elif owner(h)!=pid or cls(h)!="YiLianSoftwareOwnedFixture": raise RuntimeError("Unexpected fixture window")
    elif mode in ("target-minimize","target-hide"):
        assert bind(u,"ShowWindowAsync",W.BOOL,W.HWND,C.c_int)(h,7 if mode=="target-minimize" else 0)
    elif mode in ("placement","docked"):
        parent = bind(u,"GetParent",W.HWND,W.HWND)(h)
        class Placement(C.Structure):
            _fields_=[("length",W.UINT),("flags",W.UINT),("show",W.UINT),("min",W.POINT),("max",W.POINT),("normal",W.RECT)]
        placement=Placement(length=C.sizeof(Placement))
        assert bind(u,"GetWindowPlacement",W.BOOL,W.HWND,C.POINTER(Placement))(h,C.byref(placement))
        bounds = W.RECT()
        assert bind(u,"GetWindowRect",W.BOOL,W.HWND,C.POINTER(W.RECT))(h,C.byref(bounds))
        state=dict(parent_pid=owner(parent) if parent else None,
                   hwnd=str(h),pid=pid,minimized=bool(bind(u,"IsIconic",W.BOOL,W.HWND)(h)),
                   normal=[placement.normal.left,placement.normal.top,placement.normal.right,placement.normal.bottom],
                   parent_class=cls(parent) if parent else None,
                   visible=bool(bind(u,"IsWindowVisible",W.BOOL,W.HWND)(h)),
                   style=bind(u,"GetWindowLongPtrW",C.c_ssize_t,W.HWND,C.c_int)(h,-16),
                   rect=[bounds.left,bounds.top,bounds.right,bounds.bottom])
        if mode=="docked":
            app_pid=int(sys.argv[4])
            tops=[]
            callback=CALL(lambda window,_:tops.append(window) is None)
            u.EnumWindows(callback,0)
            host=next(window for window in tops if owner(window)==app_pid and cls(window)=="Tauri Window" and u.IsWindowVisible(window))
            origin=W.POINT()
            assert bind(u,"ClientToScreen",W.BOOL,W.HWND,C.POINTER(W.POINT))(host,C.byref(origin))
            dpi=bind(u,"GetDpiForWindow",W.UINT,W.HWND)(host)
            button=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,301)
            button_rect=W.RECT()
            assert u.GetWindowRect(button,C.byref(button_rect))
            point=W.POINT((button_rect.left+button_rect.right)//2,(button_rect.top+button_rect.bottom)//2)
            hit=bind(u,"WindowFromPoint",W.HWND,W.POINT)(point)
            foreground=bind(u,"GetForegroundWindow",W.HWND)()
            root=bind(u,"GetAncestor",W.HWND,W.HWND,W.UINT)(hit,2)
            previous=bind(u,"GetWindow",W.HWND,W.HWND,W.UINT)(host,3)
            state.update(host=host,host_covers_button=root==host,
                         target_foreground=foreground==h,host_foreground=foreground==host,
                         host_topmost=bool(u.GetWindowLongPtrW(host,-20)&8),
                         target_topmost=bool(u.GetWindowLongPtrW(h,-20)&8),
                         previous_is_target=previous==h,
                         previous_topmost=bool(previous and u.GetWindowLongPtrW(previous,-20)&8))
            client_point=W.POINT(point.x,point.y)
            assert bind(u,"ScreenToClient",W.BOOL,W.HWND,C.POINTER(W.POINT))(h,C.byref(client_point))
            child=bind(u,"ChildWindowFromPointEx",W.HWND,W.HWND,W.POINT,W.UINT)(h,client_point,0x7)
            state.update(origin=[origin.x,origin.y],dpi=dpi,above_host=tops.index(h)<tops.index(host),
                         button_hit=hit==button or (hit==h and child==button),hit=hit,target=h,control=button,child=child,
                         target_order=tops.index(h),host_order=tops.index(host))
        print(json.dumps(state))
    elif mode=="toggle":
        checkbox=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,304)
        before=message(checkbox,0x00f0,0,0)
        message(checkbox,0x00f5,0,0)
        after=message(checkbox,0x00f0,0,0)
        print(json.dumps([before,after]))
    elif mode=="button":
        button=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,301)
        message(button,0x00f5,0,0)
        caption=C.create_unicode_buffer(64)
        message(button,0x000d,len(caption),C.addressof(caption))
        print(caption.value)
    elif mode=="typing":
        edit=bind(u,"GetDlgItem",W.HWND,W.HWND,C.c_int)(h,302)
        for ch in "desk125": message(edit,0x0102,ord(ch),0)
        result=C.create_unicode_buffer(128);message(edit,0x000d,128,C.addressof(result))
        assert result.value=="desk125",result.value
        print(result.value)
    else:
        # Capture only the verified fixture HWND on the private desktop.
        native=ImageGrab.grab(window=h)
        assert max(sum(high-low for low,high in native.convert("RGB").getextrema()),0)>100
        native.save(sys.argv[4])
else:
    h=find("Tauri Window")
    if mode=="minimize": assert post(h,0x0112,0xf020,0)
    elif mode=="select-host":
        # WebView CDP clicks bypass OS activation. Select the workbench on its
        # private desktop just as selecting its taskbar item would do.
        place=bind(u,"SetWindowPos",W.BOOL,W.HWND,W.HWND,C.c_int,C.c_int,C.c_int,C.c_int,W.UINT)
        assert place(h,W.HWND(-1),0,0,0,0,0x0013)
        assert place(h,W.HWND(-2),0,0,0,0,0x0013)
    elif mode=="close": assert post(h,0x0010,0,0)
    elif mode=="move":
        rect=W.RECT()
        assert bind(u,"GetWindowRect",W.BOOL,W.HWND,C.POINTER(W.RECT))(h,C.byref(rect))
        dx,dy=(int(arg) for arg in sys.argv[3:5])
        assert bind(u,"SetWindowPos",W.BOOL,W.HWND,W.HWND,C.c_int,C.c_int,C.c_int,C.c_int,W.UINT)(
            h,None,rect.left+dx,rect.top+dy,0,0,0x0015)
    elif mode=="state":
        visible=bind(u,"IsWindowVisible",W.BOOL,W.HWND)(h)
        iconic=bind(u,"IsIconic",W.BOOL,W.HWND)(h)
        print(json.dumps(dict(visible=bool(visible),minimized=bool(iconic))))
    else: raise ValueError(mode)
