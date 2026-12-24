import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../../components/ui";
import { useTheme } from "../../theme";
import { Layers } from "lucide-react";
import {getSnapshot, getWindowState, WORKBENCH_SIGNALS} from "./desktopWorkbenchApi";
import {pageOnMonitor} from "./workbenchGrid";
import {MotionWallControls} from "./MotionWall";

type Provider = "wallpaper_engine" | "lively";
type WallpaperPreset = "daylight" | "night";
type TargetAction = { type: "native"; preset?: WallpaperPreset } | { type: "playback"; provider: Provider; play: boolean };
interface MonitorWallpaper { id: string; label: string; path: string }
interface ProviderStatus { id: Provider; running: boolean; commandAvailable: boolean; version: string | null }
interface WallpaperState { monitors: MonitorWallpaper[]; providers: ProviderStatus[] }

const names = { wallpaper_engine: "Wallpaper Engine", lively: "Lively Wallpaper" } as const;
const presets = { daylight: "白昼", night: "夜色" } as const;
const LINK_THEME_KEY = "yilian:desktop-link-theme";

interface WallpaperPages {
  scope:string;
  current:string|null;
  pages:{id:string;name:string}[];
  lowMemory:boolean;
}

function PageWallpaperSettings(){
  const [data,setData]=useState<WallpaperPages>();
  const [choice,select]=useState("");
  const [error,setError]=useState("");
  const [revision,retry]=useState(0);
  useEffect(()=>{
    let live=true, sequence=0;
    async function read(){
      const turn=++sequence;
      try {
        const [snapshot,info]=await Promise.all([getSnapshot(),getWindowState()]);
        if(!live||sequence!==turn)return;
        const onScreen=pageOnMonitor(snapshot.layout.pages,info.activeMonitorId,info.monitors.map(m=>m.id));
        const pages=onScreen.map(({id,name})=>({id,name}));
        const current=localStorage.getItem("yilian.desktop.page."+snapshot.scope);
        setData({scope:snapshot.scope,pages,current,lowMemory:snapshot.low_memory});
        setError("");
      }catch{
        if(!live||sequence!==turn)return;
        setError("暂时无法读取布局。");
      }
    }
    void read();
    const channel=new BroadcastChannel(WORKBENCH_SIGNALS);
    channel.onmessage=({data})=>{
      if(data?.kind==="scope"){setData(undefined);select("");void read();}
      else if(data?.kind==="saved")void read();
    };
    const change=(event:StorageEvent)=>{
      if(event.key?.startsWith("yilian.desktop.page.")){select("");void read();}
    };
    window.addEventListener("focus",read);
    window.addEventListener("storage",change);
    return ()=>{
      live=false;
      channel.close();
      window.removeEventListener("focus",read);
      window.removeEventListener("storage",change);
    };
  },[revision]);
  const selected=data?.pages.find(p=>p.id===choice)??data?.pages.find(p=>p.id===data.current)??data?.pages[0];
  return <section className="mw-page-settings" aria-label="组件外观">
    <div className="mw-page-title"><Layers size={16}/><h3 className="text-sm">组件外观</h3></div>
    {error?<p role="alert">{error} <Button variant="ghost" size="sm" onClick={()=>{setError("");retry(n=>n+1);}}>重试</Button></p>
      :!data?<p role="status">正在读取布局…</p>
      :!selected?<p>先启用桌面组件，即可调整外观。</p>
      :<>
        <label className="mw-page-label">桌面布局
          <select className="ui-input" value={selected.id} onChange={event=>select(event.target.value)}>
            {data.pages.map(p=><option key={p.id} value={p.id}>{p.name}{p.id===data.current?" · 使用中":""}</option>)}
          </select>
        </label>
        <MotionWallControls key={data.scope} scope={data.scope} pageId={selected.id} lowMemory={data.lowMemory}/>
        {selected.id!==data.current&&<p>只更改所选布局。切换后即可查看。</p>}
      </>}
  </section>;
}

export default function DesktopThemeSettings() {
  const theme = useTheme();
  const [state, setState] = useState<WallpaperState | null>(null);
  const [target, setTarget] = useState("");
  const [pending, setPending] = useState<TargetAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [linkTheme, setLinkTheme] = useState(() => localStorage.getItem(LINK_THEME_KEY) === "true");

  async function refresh() {
    setError("");
    setBusy(true);
    try {
      const result = await invoke<WallpaperState>("desktop_wallpaper_status");
      setState(result);
      setTarget(id => result.monitors.some(monitor => monitor.id === id) ? id : result.monitors[0]?.id ?? "");
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void refresh(); }, []);
  async function apply() {
    if (!pending) return;
    setBusy(true);
    setStatus("");
    setError("");
    const action = pending;
    setPending(null);
    try {
      if (action.type === "native") {
        const result = await invoke<MonitorWallpaper | null>("desktop_wallpaper_apply", { monitor: target, preset: action.preset });
        if (!result) { setStatus("已取消壁纸选择。"); return; }
        setState(current => current ? { ...current, monitors: current.monitors.map(monitor => monitor.id === result.id ? result : monitor) } : null);
        if (linkTheme && action.preset) theme.setMode(action.preset === "daylight" ? "light" : "dark");
        setStatus(`${result.label}的 Windows 壁纸已更新。`);
      } else {
        await invoke("desktop_wallpaper_playback", { provider: action.provider, play: action.play });
        setStatus(`已向 ${names[action.provider]} 发送${action.play ? "播放" : "暂停"}命令。`);
      }
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function preview(open: boolean) {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const visible = await invoke<boolean | null>("desktop_wallpaper_engine_preview", { open });
      if (visible === null) setStatus("已取消视频选择。");
      else setStatus(visible ? "Wallpaper Engine 预览窗口已打开。" : "Wallpaper Engine 预览窗口已关闭。");
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  const monitor = state?.monitors.find(item => item.id === target);
  const externalRunning = state?.providers.some(provider => provider.running);
  return (
    <div className="space-y-4">
      <PageWallpaperSettings/>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Windows 壁纸</h3>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}>刷新状态</Button>
      </div>
      {monitor && <div className="space-y-2">
        <label className="block text-sm">目标显示器
          <select className="ui-input block w-full" value={target} disabled={busy || Boolean(pending)} onChange={event => setTarget(event.target.value)}>
            {state?.monitors.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <p className="break-all text-sm text-[var(--text-muted)]">{monitor.path || "未设置原生图片壁纸"}</p>
        <label className="block text-sm"><input type="checkbox" checked={linkTheme}
          onChange={event => { setLinkTheme(event.target.checked); localStorage.setItem(LINK_THEME_KEY, String(event.target.checked)); }} /> 内置壁纸同步界面明暗</label>
        <div className="flex flex-wrap gap-2">
          {Object.entries(presets).map(([key, name]) => <Button key={key} variant="secondary" size="sm"
            disabled={busy || externalRunning || Boolean(pending)} onClick={() => setPending({ type: "native", preset: key as WallpaperPreset })}>{name}壁纸</Button>)}
          <Button variant="secondary" size="sm" disabled={busy || externalRunning || Boolean(pending)}
            onClick={() => setPending({ type: "native" })}>选取图片</Button>
        </div>
        {externalRunning && <p className="text-sm text-[var(--text-muted)]">外部壁纸软件正在运行。结束外部会话后可设置 Windows 壁纸。</p>}
      </div>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">外部壁纸提供者</legend>
        {state?.providers.map(provider => <div key={provider.id} className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm">{names[provider.id]}{provider.version ? ` · ${provider.version}` : ""}</p>
            <p className="text-sm text-[var(--text-muted)]">{provider.running ? (provider.commandAvailable ? "运行中 · 命令行可用" : "运行中 · 命令行不可访问") : "未运行"}</p>
          </div>
          {provider.commandAvailable && <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy || Boolean(pending)}
              onClick={() => setPending({ type: "playback", provider: provider.id, play: true })}>播放</Button>
            <Button size="sm" variant="secondary" disabled={busy || Boolean(pending)}
              onClick={() => setPending({ type: "playback", provider: provider.id, play: false })}>暂停</Button>
            {provider.id === "wallpaper_engine" && <>
              <Button size="sm" variant="secondary" disabled={busy || Boolean(pending)}
                onClick={() => void preview(true)}>在窗口预览视频</Button>
              <Button size="sm" variant="secondary" disabled={busy || Boolean(pending)}
                onClick={() => void preview(false)}>关闭预览</Button>
            </>}
          </div>}
        </div>)}
      </fieldset>
      {pending && <div className="space-y-2 rounded-lg border border-[var(--border-soft)] p-3" aria-live="polite">
        <p className="text-sm">{pending.type === "native"
          ? `应用到${monitor?.label ?? "所选显示器"}？`
          : `在 ${names[pending.provider]} 中${pending.play ? "播放" : "暂停"}所有壁纸？`}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setPending(null)}>取消</Button>
          <Button size="sm" onClick={() => void apply()}>确认</Button>
        </div>
      </div>}
      {busy && <p role="status" className="text-sm">正在与壁纸提供者通信…</p>}
      {status && <p role="status" className="text-sm">{status}</p>}
      {error && <p role="alert" className="break-words text-sm text-[var(--danger)]">{error}</p>}
    </div>
  );
}
