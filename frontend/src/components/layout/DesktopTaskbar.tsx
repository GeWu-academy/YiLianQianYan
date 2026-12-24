import SystemNotifications from "../../features/notifications/SystemNotifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, ChevronDown, Ellipsis, Minus, Search, Settings, X, PanelsLeftBottom, PanelTop, PanelBottom } from "lucide-react";
import { useLocation } from "react-router-dom";
import PaperBoat from "../ui/PaperBoat";
import { openCommandPalette } from "../ui/CommandPalette";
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
  const moreButton=useRef<HTMLButtonElement>(null);
  const stagePanel=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!stage) return;
    stagePanel.current?.focus();
    function dismiss(event:PointerEvent){
      if(!stagePanel.current?.contains(event.target as Node)) setStage(false);
    }
    function escape(event:KeyboardEvent){
      if(event.key==="Escape"){event.stopPropagation();setStage(false);moreButton.current?.focus();}
    }
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("keydown",escape,true);
    return ()=>{document.removeEventListener("pointerdown",dismiss,true);document.removeEventListener("keydown",escape,true);};
  },[stage]);
  useEffect(()=>{setStage(false);},[location.key]);
  const [top,setTop]=useState(()=>localStorage.getItem("yilian.desktop.bar")!=="bottom");
  const { preferences } = useProductPreferences();
  const [menu, setMenu] = useState<"apps" | "windows" | null>(null);
  const [time,setTime]=useState(()=>new Date());
  useEffect(()=>{
    if(menu!=="windows") return;
    setTime(new Date());
    const timer=setInterval(()=>setTime(new Date()),15000);
    return ()=>clearInterval(timer);
  },[menu]);
  const [query, setQuery] = useState("");
  const [windows, setWindows] = useState<DesktopWindowInfo[]>([]);
  const [local, setLocal] = useState<LocalTask[]>([]);
  const previousTask = useRef<string>();
  const search = useRef<HTMLInputElement>(null);
  const appsButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const panel = useDialogFocusLifecycle({open:menu !== null,onClose:close,returnFocusRef:trigger});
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
    else panel.current?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !moreButton.current?.contains(target) && !appsButton.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown",outside);
    return () => document.removeEventListener("pointerdown",outside);
  }, [menu,close,panel]);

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
  const toggleMenu = (next:"apps"|"windows") => {
    trigger.current = next === "apps" ? appsButton.current : moreButton.current;
    setStage(false);
    setQuery("");
    setMenu(current => current === next ? null : next);
  };
  const stageVisible=stage && windowCount>0;
  const placeBar=()=>{localStorage.setItem("yilian.desktop.bar",top?"bottom":"top");setTop(!top);close();};
  const positionLabel=top?"状态栏移到底部":"状态栏置顶";
  return <><nav className="desktop-taskbar" data-placement={top?"top":"bottom"} aria-label="桌面任务栏">
    <button type="button" className="desk-brand" aria-label="显示管理台" title="返回桌面"
      aria-current={isDesktopHome(location.pathname)?"page":undefined} onClick={()=>{close();localNavigate("/desktop");}}>
      <PaperBoat size={28}/><strong>忆涟千言</strong>
    </button>
    <button type="button" className="desk-link" aria-label="今日计划" aria-current={location.pathname==="/today"?"page":undefined}
      onClick={()=>choose("/today")}>今日<span>计划</span></button>
    <button type="button" className="desk-link" aria-label="小涟动态" title="查看主动跟进与日记"
      aria-current={location.pathname==="/proactive"?"page":undefined} onClick={()=>{close();localNavigate("/proactive");}}>动态</button>
    <button type="button" ref={appsButton} aria-label="应用" className="desk-link desk-apps-trigger"
      aria-expanded={menu==="apps"} aria-haspopup="dialog" onClick={()=>toggleMenu("apps")}>应用<ChevronDown size={14}/></button>
    <button type="button" className="desk-search-trigger" title="搜索应用和命令 (Ctrl+K)" aria-label="搜索应用和命令"
      aria-keyshortcuts="Control+k" aria-haspopup="dialog" onClick={()=>{setStage(false);openCommandPalette();}}>
      <Search size={18}/>
    </button>
    <SystemNotifications/>
    <button type="button" className="desk-settings" aria-label="设置" title="设置 (Ctrl+,)" aria-current={location.pathname==="/settings"?"page":undefined} onClick={()=>choose("/settings")}><Settings size={18}/></button>
    <button type="button" ref={moreButton} className="desk-more" aria-label="更多"
      title={service==="offline" ? "更多 · 本地服务未连接" : "更多 · 窗口与布局"} aria-expanded={menu==="windows"}
      aria-haspopup="dialog" onClick={()=>toggleMenu("windows")}>
      <Ellipsis size={20}/>
      {service==="offline" && <span className="desk-offline" role="status"><span className="sr-only">本地服务未连接</span></span>}
    </button>
    {menu && <div className="desk-backdrop" aria-hidden="true" onClick={close}/>}
    {menu && <section className={"desk-popover desk-popover-"+menu} ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={menu==="apps"?"应用启动器":"窗口管理"}>
      <header><h2>{menu==="apps"?"应用":"打开的窗口"}</h2><button type="button" aria-label="关闭面板" onClick={close}><X size={17}/></button></header>
      {menu==="apps" ? <>
        <label className="desk-app-search"><Search size={16}/><input ref={search} type="search" aria-label="搜索应用" placeholder="搜索应用" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if (!e.nativeEvent.isComposing && e.key==="Enter" && apps[0]) {e.preventDefault();choose(apps[0].to);}}}/></label>
        <div className="desk-app-groups">{(["core","capability","system"] as const).map((group,i)=>{
          const items=apps.filter(app=>app.group===group);
          return items.length>0 && <section key={group}><h3>{["工作","工具","系统"][i]}</h3><div className="desk-app-grid">{items.map(app=><button key={app.id} type="button" onClick={()=>choose(app.to)}><WorkspaceIcon name={app.workspaceIcon} size={23}/><span>{app.label}</span></button>)}</div></section>;
        })}{apps.length===0 && <p role="status">没有找到匹配的应用</p>}</div>
      </> : <>
      <div className="desk-window-list" role="group" aria-label="窗口列表">
        {windowCount===0 && <p>还没有打开的窗口</p>}
        {windows.map(item=><div key={item.module}><button className="desk-window-name" onClick={()=>command(item.module,"focus")}><AppWindow size={16}/>{item.title}{item.minimized && <small>已最小化</small>}</button>
          {!item.minimized && <button aria-label={"最小化"+item.title} title="最小化" onClick={()=>command(item.module,"minimize")}><Minus size={16}/></button>}
          <button aria-label={"关闭"+item.title} title="关闭窗口" onClick={()=>command(item.module,"close")}><X size={16}/></button></div>)}
        {localTasks.map(task=><div key={task.id}>
          <button type="button" className="desk-window-name" aria-current={task.id===active?.id?"page":undefined}
            title={task.detail || task.title} onClick={()=>restore(task)}>
            <WorkspaceIcon name={desktopAppFor(task.route.split(/[?#]/)[0])?.workspaceIcon ?? "more"} size={18} variant="color"/>
            {task.title}
          </button>
          <button type="button" aria-label={"关闭"+task.title} title={"关闭"+task.title} onClick={()=>closeLocal(task)}><X size={16}/></button>
        </div>)}
      </div>
      <div className="desk-layout-actions">
        <button type="button" onClick={()=>{close();setStage(true);}}><PanelsLeftBottom size={16}/>台前调度</button>
        <button type="button" onClick={placeBar}>{top?<PanelBottom size={16}/>:<PanelTop size={16}/>}{positionLabel}</button>
      </div>
      <footer>
        <button type="button" className="desk-service-status" onClick={()=>choose("/system")}>
          <span aria-hidden="true" data-service={service}/>本地服务{serviceLabel}
        </button>
        <time title={time.toLocaleDateString()}>{time.toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit"})}</time>
      </footer>
      </>}
    </section>}
  </nav>
  {stage && <aside ref={stagePanel} tabIndex={-1} className="desk-stage stage-panel" aria-label="台前调度窗口" data-top={top}>
    <header><PanelsLeftBottom size={17}/><strong>台前</strong><small>{windowCount} 项</small>
      <button type="button" aria-label="收起台前调度" onClick={()=>{setStage(false);moreButton.current?.focus();}}><X size={16}/></button>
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
