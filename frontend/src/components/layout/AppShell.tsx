import { Suspense, useCallback, useEffect, useRef } from "react";
import { LayoutGrid } from "lucide-react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useContentTransition } from "../ui/surfaceMotion";
import { useTheme } from "../../theme";
import { APP_CONTENT_VIEWPORT_CLASS_NAME } from "./workspaceLayout";
import RouteLoadingSurface from "./RouteLoadingSurface";
import RouteErrorBoundary from "./RouteErrorBoundary";
import { useUiNavigationShortcuts } from "./useUiNavigationShortcuts";
import { CommandPalette, CyreneToast, showToast } from "../ui";
import DesktopLinkRouter from "../../surfaces/desktop/DesktopLinkRouter";
import { useScreenAwakePreference } from "../../surfaces/desktop/WindowPreferences";
import DesktopTaskbar from "./DesktopTaskbar";
import { currentDesktopWindowModule, desktopWindowModule, isNativeDesktop, onDesktopNavigate, openDesktopWindow } from "../../surfaces/desktop/desktopWindows";

export default function AppShell() {
  const { theme, resolvedScheme } = useTheme();
  useScreenAwakePreference();
  const location = useLocation();
  const navigate = useNavigate();
  // Keep unsent desktop text in this window only, never in browser storage.
  const desktopDraft = useRef("");
  useEffect(() => {
    const reset = () => { desktopDraft.current = ""; };
    window.addEventListener("yilian:profile-transition",reset);
    return () => window.removeEventListener("yilian:profile-transition",reset);
  }, []);
  const nav = useRef(navigate);
  nav.current = navigate;
  const owner = currentDesktopWindowModule();
  const path = location.pathname + location.search + location.hash;
  const module = desktopWindowModule(path);
  const needsHandoff = Boolean(owner && module !== owner);
  const lastOwned = useRef({route: "/" + (owner ?? "desktop"), state: null as unknown});
  const lastRequest = useRef<string | null>(null);
  const transition = useContentTransition<HTMLElement>(location.pathname.startsWith("/chat/") ? "/chat" : location.pathname);
  const localNavigate = useCallback((route:string, state?:unknown) => navigate(route,{state}),[navigate]);
  const openRoute = useCallback((route:string, state?:unknown) => {
    if (!isNativeDesktop() || !owner || desktopWindowModule(route) === owner) {
      navigate(route,{state});
      return;
    }
    void openDesktopWindow(route,state).catch(error => showToast("无法打开窗口：" + String(error),"error"));
  }, [navigate,owner]);
  useUiNavigationShortcuts(openRoute);

  useEffect(() => {
    if (!isNativeDesktop()) return;
    let stopped = false;
    let stop: (() => void) | undefined;
    void onDesktopNavigate((route,state) => nav.current(route,{state})).then(unlisten => {
      if (stopped) unlisten(); else stop=unlisten;
    }).catch(error=>{if(!stopped)showToast("窗口导航未连接：" + String(error),"error");});
    return () => {stopped=true;stop?.();};
  }, []);
  useEffect(() => {
    if (!owner) return;
    if (!needsHandoff) {
      lastOwned.current={route:path,state:location.state};
      lastRequest.current=null;
      return;
    }
    if (lastRequest.current === location.key) return;
    lastRequest.current=location.key;
    const previous = lastOwned.current;
    void openDesktopWindow(path,location.state).catch(error=>showToast("无法切换窗口：" + String(error),"error"));
    navigate(previous.route,{replace:true,state:previous.state});
  }, [location.key,location.state,navigate,needsHandoff,owner,path]);

  return <div className="app-shell desktop-shell relative flex h-screen w-screen overflow-hidden text-[var(--text)]"
    data-color-scheme={resolvedScheme} data-background-mode={theme.bgMode} data-shell-host={owner ? "work-window" : "desktop"}>
    <CommandPalette onNavigate={openRoute} />
    <CyreneToast />
    {owner ? <div className="desk-content-header"><button type="button" onClick={()=>openRoute("/desktop")}><LayoutGrid size={15}/>显示管理台</button></div> : null}
    <main ref={transition} className={APP_CONTENT_VIEWPORT_CLASS_NAME + " desktop-page-area workspace-region"}>
      <Suspense fallback={<RouteLoadingSurface/>}><RouteErrorBoundary>
        {needsHandoff ? <p role="status">正在切换窗口…</p> : owner ? <DesktopLinkRouter owner={owner} sourceModule={module}><Outlet/></DesktopLinkRouter> : <Outlet context={desktopDraft}/>}
      </RouteErrorBoundary></Suspense>
    </main>
    {!owner && <DesktopTaskbar openRoute={openRoute} localNavigate={localNavigate}/>}
  </div>;
}
