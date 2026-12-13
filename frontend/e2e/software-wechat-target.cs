// Inert UIA fixture. No account, transport, editor, WeChat DLLs or send button.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

class PrivateChatFixture {
  delegate IntPtr Procedure(IntPtr h, uint m, IntPtr w, IntPtr l);
  static readonly Procedure proc=ProcessMessage;
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct WindowClass {
    public uint style;
    public Procedure wndProc;
    public int classExtra, windowExtra;
    public IntPtr instance, icon, cursor, background;
    public string menu, name;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Msg {
    public IntPtr hwnd;
    public uint id;
    public IntPtr wParam,lParam;
    public uint time;
    public int x,y;
    public uint extra;
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern ushort RegisterClassW(ref WindowClass wc);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint ex,string cls,string name,uint style,int x,int y,int width,int height,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessageW(out Msg msg,IntPtr hwnd,uint first,uint last);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref Msg msg);
  [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int how);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint tid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr obj,int kind,StringBuilder data,uint maxBytes,out uint used);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandleW(IntPtr name);
  static IntPtr ProcessMessage(IntPtr h,uint m,IntPtr w,IntPtr l) {
    if(m==2) PostQuitMessage(0);
    if(m==0x111) Console.WriteLine("UNEXPECTED_CONTROL_DISPATCH");
    return DefWindowProcW(h,m,w,l);
  }
  static int Main() {
    var root=Environment.GetEnvironmentVariable("YILIAN_PRIVATE_CHAT_ROOT");
    if(String.IsNullOrEmpty(root) || !Path.GetFileName(root).StartsWith("yilian-private-chat-") ||
        !String.Equals(Path.Combine(root,"Weixin.exe"),typeof(PrivateChatFixture).Assembly.Location,StringComparison.OrdinalIgnoreCase))return 11;
    var label=new StringBuilder(180);uint bytes;
    if(!GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),2,label,360,out bytes) ||
       !label.ToString().StartsWith("YiLianWorkbenchQA-"))return 12;
    var mod=GetModuleHandleW(IntPtr.Zero);
    var wc=new WindowClass {name="QtYiLianPrivateTestQWindowIcon",instance=mod,wndProc=proc,background=(IntPtr)6};
    if(RegisterClassW(ref wc)==0)return 13;
    var top=CreateWindowExW(0,wc.name,"YiLian private test • No messaging",0x10cf0000,120,120,790,620,IntPtr.Zero,IntPtr.Zero,mod,IntPtr.Zero);
    if(top==IntPtr.Zero)return 14;
    for(int i=0;i<86;i++) {
      string text=i==85 ? "Fixture status 936" : "Item "+(i+1);
      var b=CreateWindowExW(0,"BUTTON",text,0x50010000,12+150*(i%5),10+29*(i/5),147,25,top,(IntPtr)(851+i),mod,IntPtr.Zero);
      if(b==IntPtr.Zero)return 15;
    }
    ShowWindow(top,4);
    Console.WriteLine("READY:"+top.ToInt64()+":"+label);
    Console.Out.Flush();
    Msg msg;
    while(GetMessageW(out msg,IntPtr.Zero,0,0)>0) DispatchMessageW(ref msg);
    return 0;
  }
}
