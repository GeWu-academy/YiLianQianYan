import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, ChevronUp, LayoutGrid, Minus, Monitor, Search, X } from "lucide-react";
import { useLocation } from "react-router-dom";
import WorkspaceIcon from "../ui/WorkspaceIcon";
import { useDialogFocusLifecycle } from "../ui/useDialogFocusLifecycle";
import { DESKTOP_APPS, desktopAppFor, searchDesktopApps } from "./desktopApps";
import { closeOnHome, controlDesktopWindow, desktopWindowModule, isDesktopHome, isNativeDesktop, listDesktopWindows, onDesktopWindowsChanged, type DesktopWindowInfo } from "../../surfaces/desktop/desktopWindows";
import { useProductPreferences } from "../system/useProductPreferences";
import { TRUSTED_MODULES } from "../system/productPreferences";
import { healthCheck } from "../../api/system";
import { useVisibleRefresh } from "../system/useVisibleRefresh";
import { showToast } from "../ui";
import "./desktopTaskbar.css";

interface LocalTask { id: string; title: string; route: string; state: unknown }
interface Props {
  openRoute: (route: string, state?: unknown) => void;
  localNavigate: (route: string, state?: unknown) => void;
}

export default function DesktopTaskbar({ openRoute, localNavigate }: Props) {
  const location = useLocation();
  const { preferences } = useProductPreferences();
  const [menu, setMenu] = useState<"apps" | "windows" | null>(null);
  const [query, setQuery] = useState("");
  const [windows, setWindows] = useState<DesktopWindowInfo[]>([]);
  const [local, setLocal] = useState<LocalTask[]>([]);
  const previousTask = useRef<string>();
  const search = useRef<HTMLInputElement>(null);
  const appsButton = useRef<HTMLButtonElement>(null);
  const windowsButton = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLElement>(null);
  const close = useCallback(() => setMenu(null), []);
  const panel = useDialogFocusLifecycle({open:menu !== null,onClose:close});
  const active = desktopAppFor(location.pathname);
  const native = isNativeDesktop();
  const [service,setService] = useState<"connecting"|"healthy"|"offline">("connecting");
  useVisibleRefresh(async () => {
    const health = await healthCheck();
    setService(health?.status === "healthy" && health.database === "healthy" ? "healthy" : "offline");
  });
  const serviceLabel = {connecting:"正在连接",healthy:"已连接",offline:"未连接"}[service];

  useEffect(() => {
    const previous = previousTask.current;
    previousTask.current = active?.id;
    if (isDesktopHome(location.pathname)) {
      if (previous && closeOnHome() && !location.state?.returningWorkWindow) {
        setLocal(tasks => tasks.filter(task => task.id !== previous));
      }
      return;
    }
    if (!active) return;
    const entry = { id:active.id, title:active.label, route:location.pathname + location.search + location.hash, state:location.state };
    setLocal(previous => {
      const index = previous.findIndex(item => item.id === entry.id);
      if (index < 0) return [...previous,entry];
      return previous.map((item,i) => i === index ? entry : item);
    });
  }, [location,active]);

  useEffect(() => {
    if (!native) return;
    let active = true;
    let sequence = 0;
    let stop: (()=>void) | undefined;
    const refresh = () => {
      const ticket = ++sequence;
      void listDesktopWindows().then(items => {if (active && ticket === sequence) setWindows(items);})
        .catch(error => {if (active && ticket === sequence) showToast("无法读取工作窗口：" + String(error),"error");});
    };
    void onDesktopWindowsChanged(refresh).then(unlisten => {if (active) {stop=unlisten;refresh();} else unlisten();})
      .catch(error => {if (active) showToast(String(error),"error");});
    window.addEventListener("focus",refresh);
    return () => {active=false;stop?.();window.removeEventListener("focus",refresh);};
  }, [native]);
  useEffect(() => {
    if (!menu) return;
    if (menu === "apps") search.current?.focus();
    const outside = (event: PointerEvent) => {if (event.target instanceof Node && !bar.current?.contains(event.target)) close();};
    document.addEventListener("pointerdown",outside);
    return () => document.removeEventListener("pointerdown",outside);
  }, [menu,close]);

  const choose = (route:string) => {close();openRoute(route);};
  const command = (id:string, action:"focus"|"minimize"|"close") => {
    void controlDesktopWindow(id,action).then(() => listDesktopWindows()).then(setWindows)
      .catch(error => showToast("窗口操作未完成：" + String(error),"error"));
    if (action === "focus") close();
  };
  const restore = (task:LocalTask) => {close();localNavigate(task.route,task.state);};
  const closeLocal = (task:LocalTask) => {
    if (task.id === active?.id) localNavigate("/desktop");
    setLocal(items => items.filter(item => item.id !== task.id));
  };
  const apps = searchDesktopApps(query, DESKTOP_APPS.filter(app => {
    const module = TRUSTED_MODULES.find(item => item.navigation === app.id);
    return (!module || module.mandatory || preferences.enabled_modules.includes(module.id))
      && preferences.navigation.find(item=>item.id === app.id)?.visible !== false;
  }));
  const localTasks = local.filter(task => !windows.some(window => window.module === desktopWindowModule(task.route)));
  const windowCount = windows.length + localTasks.length;
  const toggleMenu = (next:"apps"|"windows") => {setQuery("");setMenu(current => current === next ? null : next);};
  return <nav className="desktop-taskbar" aria-label="桌面任务栏" ref={bar}>
    <button type="button" ref={appsButton} className="desk-apps-trigger" aria-expanded={menu==="apps"} aria-haspopup="dialog" onClick={()=>toggleMenu("apps")}><LayoutGrid size={19}/>应用</button>
    <button type="button" className="desk-home-trigger" aria-label="显示管理台" title="显示管理台" aria-current={location.pathname==="/desktop"?"page":undefined} onClick={()=>{close();localNavigate("/desktop");}}><Monitor size={19}/><span>管理台</span></button>
    <div className="desk-task-strip" aria-label="已打开的工作">
      {windows.map(item=><button key={item.module} type="button" className="desk-task-button" aria-label={"切换到"+item.title} title={item.title} data-minimized={item.minimized||undefined} onClick={()=>command(item.module,"focus")}><AppWindow size={16}/><span>{item.title}</span></button>)}
      {localTasks.map(task=><button key={task.id} type="button" className="desk-task-button" aria-current={active?.id === task.id?"page":undefined} aria-label={"切换到"+task.title} title={task.title} onClick={()=>restore(task)}><WorkspaceIcon name={desktopAppFor(task.route.split(/[?#]/)[0])?.workspaceIcon ?? "more"} size={17} variant="mono"/><span>{task.title}</span></button>)}
    </div>
    <button type="button" className="desk-service-status" title={"本地服务：" + serviceLabel} aria-label={"本地服务：" + serviceLabel} onClick={()=>choose("/system")}>
      <span aria-hidden="true" data-service={service}/>
    </button>
    <button type="button" ref={windowsButton} className="desk-window-trigger" aria-label="窗口列表" title="窗口列表" aria-expanded={menu==="windows"} aria-haspopup="dialog" onClick={()=>toggleMenu("windows")}><AppWindow size={18}/><span>窗口</span><b>{windowCount}</b><ChevronUp size={14}/></button>
    {menu && <div className="desk-backdrop" aria-hidden="true" onClick={close}/>}
    {menu && <section className={"desk-popover desk-popover-"+menu} ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={menu==="apps"?"应用启动器":"窗口管理"}>
      <header><h2>{menu==="apps"?"应用":"打开的窗口"}</h2><button type="button" aria-label="关闭面板" onClick={close}><X size={18}/></button></header>
      {menu==="apps" ? <>
        <label className="desk-app-search"><Search size={16}/><input ref={search} type="search" aria-label="搜索应用" placeholder="搜索应用" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if (!e.nativeEvent.isComposing && e.key==="Enter" && apps[0]) {e.preventDefault();choose(apps[0].to);}}}/></label>
        <div className="desk-app-groups">{(["core","capability","system"] as const).map((group,i)=>{
          const items=apps.filter(app=>app.group===group);
          return items.length>0 && <section key={group}><h3>{["工作","工具","系统"][i]}</h3><div className="desk-app-grid">{items.map(app=><button key={app.id} type="button" onClick={()=>choose(app.to)}><WorkspaceIcon name={app.workspaceIcon} size={23}/><span>{app.label}</span></button>)}</div></section>;
        })}{apps.length===0 && <p role="status">没有找到匹配的应用</p>}</div>
      </> : <div className="desk-window-list">
        {windowCount===0 && <p>还没有打开的窗口</p>}
        {windows.map(item=><div key={item.module}><button className="desk-window-name" onClick={()=>command(item.module,"focus")}><AppWindow size={16}/>{item.title}{item.minimized && <small>已最小化</small>}</button>
          {!item.minimized && <button aria-label={"最小化"+item.title} title="最小化" onClick={()=>command(item.module,"minimize")}><Minus size={16}/></button>}
          <button aria-label={"关闭"+item.title} title="关闭窗口" onClick={()=>command(item.module,"close")}><X size={16}/></button></div>)}
        {localTasks.map(task=><div key={task.id}><button className="desk-window-name" onClick={()=>restore(task)}><AppWindow size={16}/>{task.title}</button><button aria-label={"关闭"+task.title} onClick={()=>closeLocal(task)}><X size={16}/></button></div>)}
      </div>}
    </section>}
  </nav>;
}
