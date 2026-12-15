import SystemNotifications from "../../features/notifications/SystemNotifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { Sun, Sparkles, AppWindow, ChevronUp, LayoutGrid, Minus, Monitor, Search, X, PanelsLeftBottom, PanelTop, PanelBottom } from "lucide-react";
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
import "../../surfaces/desktop/stage.css";

interface LocalTask { id: string; title: string; route: string; state: unknown; visited: number; detail?:string }
interface Props {
  openRoute: (route: string, state?: unknown) => void;
  localNavigate: (route: string, state?: unknown) => void;
}

export default function DesktopTaskbar({ openRoute, localNavigate }: Props) {
  const location = useLocation();
  const [stage,setStage]=useState(false);
  const stageButton=useRef<HTMLButtonElement>(null);
  const stagePanel=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!stage) return;
    function dismiss(event:PointerEvent){
      if(!stagePanel.current?.contains(event.target as Node) && !stageButton.current?.contains(event.target as Node)) setStage(false);
    }
    function escape(event:KeyboardEvent){
      if(event.key==="Escape"){event.stopPropagation();setStage(false);stageButton.current?.focus();}
    }
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("keydown",escape,true);
    return ()=>{document.removeEventListener("pointerdown",dismiss,true);document.removeEventListener("keydown",escape,true);};
  },[stage]);
  useEffect(()=>{setStage(false);},[location.key]);
  const [top,setTop]=useState(()=>localStorage.getItem("yilian.desktop.bar")!=="bottom");
  const [time,setTime]=useState(()=>new Date());
  useEffect(()=>{
    const timer=setInterval(()=>setTime(new Date()),15000);
    return ()=>clearInterval(timer);
  },[]);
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
    const entry = { id:active.id, title:active.label, route:location.pathname + location.search + location.hash, state:location.state, visited:Date.now() };
    setLocal(previous => {
      const index = previous.findIndex(item => item.id === entry.id);
      if (index < 0) return [...previous,entry];
      return previous.map((item,i) => i === index ? entry : item);
    });
  }, [location,active]);

  useEffect(()=>{
    if(!active) return;
    const selector=active.id==="software"?".sw-session-name h2":
      active.id==="chat"?".chat-shell-header h1":active.id==="memory"?".memory-timeline":null;
    if(!selector) return;
    const area=document.querySelector(".desktop-page-area");
    if(!area) return;
    let last="";
    const update=()=>{
      const node=area.querySelector(selector);
      const title=node && node.getClientRects().length
        ? active.id==="memory" ? "记忆时间线" : node.textContent?.trim()??""
        : "";
      if(last===title)return;
      last=title;
      setLocal(tasks=>tasks.map(t=>t.id===active.id?{...t,detail:title===active.label?undefined:title.slice(0,100)}:t));
    };
    const observer=new MutationObserver(update);
    observer.observe(area,{childList:true,subtree:true});
    update();
    return ()=>observer.disconnect();
  },[active,location.key]);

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
    setStage(false);
    void controlDesktopWindow(id,action).then(()=>listDesktopWindows()).then(setWindows)
      .catch(error => showToast("窗口操作未完成：" + String(error),"error"));
    if (action === "focus") close();
  };
  const restore = (task:LocalTask) => {setStage(false);close();if(task.id!==active?.id)localNavigate(task.route,task.state);};
  const closeLocal = (task:LocalTask) => {
    if (task.id === active?.id) localNavigate("/desktop");
    setLocal(items => items.filter(item => item.id !== task.id));
  };
  const apps = searchDesktopApps(query, DESKTOP_APPS.filter(app => {
    const module = TRUSTED_MODULES.find(item => item.navigation === app.id);
    return (!module || module.mandatory || preferences.enabled_modules.includes(module.id))
      && preferences.navigation.find(item=>item.id === app.id)?.visible !== false;
  }));
  const localTasks = local.filter(task => task.id!=="proactive" && task.id!=="today" && !windows.some(window => window.module === desktopWindowModule(task.route)));
  const windowCount = windows.length + localTasks.length;
  const toggleMenu = (next:"apps"|"windows") => {setQuery("");setMenu(current => current === next ? null : next);};
  const stageVisible=stage && windowCount>0;
  const placeBar=()=>{localStorage.setItem("yilian.desktop.bar",top?"bottom":"top");setTop(!top);close();};
  const positionLabel=top?"状态栏移到底部":"状态栏置顶";
  return <><nav className="desktop-taskbar" data-placement={top?"top":"bottom"} aria-label="桌面任务栏" ref={bar}>
    <button type="button" ref={appsButton} className="desk-apps-trigger" aria-expanded={menu==="apps"} aria-haspopup="dialog" onClick={()=>toggleMenu("apps")}><LayoutGrid size={19}/>应用</button>
    <button type="button" className="desk-home-trigger" aria-label="显示管理台" title="显示管理台" aria-current={location.pathname==="/desktop"?"page":undefined} onClick={()=>{close();localNavigate("/desktop");}}><Monitor size={19}/><span>管理台</span></button>
    <div className="desk-task-strip" aria-label="已打开的工作">
      {windows.map(item=><button key={item.module} type="button" className="desk-task-button" aria-label={"切换到"+item.title} title={item.title} data-minimized={item.minimized||undefined} onClick={()=>command(item.module,"focus")}><AppWindow size={16}/><span>{item.title}</span></button>)}
      {localTasks.map(task=><button key={task.id} type="button" className="desk-task-button" aria-current={active?.id === task.id?"page":undefined} aria-label={"切换到"+task.title} title={task.title} onClick={()=>restore(task)}><WorkspaceIcon name={desktopAppFor(task.route.split(/[?#]/)[0])?.workspaceIcon ?? "more"} size={17} variant="mono"/><span>{task.title}</span></button>)}
    </div>
    <button type="button" className="desk-initiative" aria-label="今日计划" title="今日计划" aria-current={location.pathname==="/today"?"page":undefined} onClick={()=>choose("/today")}><Sun size={17}/><span>今天</span></button>
    <button type="button" className="desk-initiative" aria-label="小涟动态" title="小涟动态 · 查看主动跟进与日记"
      aria-current={location.pathname==="/proactive"?"page":undefined} onClick={()=>{close();localNavigate("/proactive");}}>
      <Sparkles size={17}/><span>动态</span>
    </button>
    <button type="button" className="desk-stage-toggle" aria-label="台前调度" title="台前调度" aria-pressed={stage}
      ref={stageButton} aria-expanded={stage} onClick={()=>{setStage(!stage);close();}}>
      <PanelsLeftBottom size={17}/><span>台前调度</span>
    </button>
    <button type="button" className="desk-bar-place" aria-label={positionLabel} title={positionLabel} onClick={placeBar}>
      {top?<PanelBottom size={16}/>:<PanelTop size={16}/>}
    </button>
    <SystemNotifications/>
    <button type="button" className="desk-service-status" title={"本地服务：" + serviceLabel} aria-label={"本地服务：" + serviceLabel} onClick={()=>choose("/system")}>
      <span aria-hidden="true" data-service={service}/>
    </button>
    <button type="button" ref={windowsButton} className="desk-window-trigger" aria-label="窗口列表" title="窗口列表" aria-expanded={menu==="windows"} aria-haspopup="dialog" onClick={()=>toggleMenu("windows")}><AppWindow size={18}/><span>窗口</span><b>{windowCount}</b><ChevronUp size={14}/></button>
    <time className="desk-bar-time" title={time.toLocaleDateString()}>{time.toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit"})}</time>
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
  </nav>
  {stage && <aside ref={stagePanel} className="desk-stage stage-panel" aria-label="台前调度窗口" data-top={top}>
    <header><PanelsLeftBottom size={17}/><strong>台前</strong><small>{windowCount} 项</small>
      <button type="button" aria-label="收起台前调度" onClick={()=>{setStage(false);stageButton.current?.focus();}}><X size={16}/></button>
    </header>
    <div className="stage-list">
    {!stageVisible && <p>最近访问的页面会留在这里。</p>}
    {[...localTasks].sort((a,b)=>b.visited-a.visited).map(item=><div className="stage-row" key={item.id}>
      <button className="stage-task" title={item.detail || item.title} aria-label={"带到台前 "+item.title} aria-current={active?.id===item.id?"page":undefined} onClick={()=>restore(item)}>
        <WorkspaceIcon name={desktopAppFor(item.route.split(/[?#]/)[0])?.workspaceIcon??"more"} size={30}/>
        <span><b>{item.detail||item.title}</b><small>{active?.id===item.id?"当前页面":new Date(item.visited).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})}</small></span>
      </button>
      {active?.id!==item.id && <button className="stage-action" aria-label={"移除记录 "+item.title} title="从最近访问中移除" onClick={()=>closeLocal(item)}><X size={14}/></button>}
    </div>)}
    {windows.map(item=><div className="stage-row" key={item.module}><button className="stage-task" aria-label={"带到台前 "+item.title} onClick={()=>command(item.module,"focus")}>
      <AppWindow size={25}/><span><b>{item.title}</b><small>{item.minimized?"已最小化":"已打开窗口"}</small></span>
    </button></div>)}
    </div>
    <footer>{apps.filter(app=>["/chat","/memory","/software"].includes(app.to) && app.id!==active?.id).map(app=>
      <button key={app.id} title={app.label} aria-label={app.label} onClick={()=>{setStage(false);localNavigate(app.to);}}>
        <WorkspaceIcon name={app.workspaceIcon} size={16}/>{app.label}
      </button>)}</footer>
  </aside>}</>;
}
