import { lazy, Suspense, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { listenForBrowserOpened, listenForBrowserNewTab, nativeBrowserAvailable } from "./desktop/browserBridge";
import {currentDesktopWindowModule, openDesktopWindow} from "./desktop/desktopWindows";
import RouteLoadingSurface from "../components/layout/RouteLoadingSurface";
import WorkspaceSurface from "./workspace/WorkspaceSurface";
import DesktopSurfaceSkeleton from "./desktop/DesktopSurfaceSkeleton";

import { useDesktopWorkbenchBridge } from "./desktop/desktopWorkbenchBridge";
import { useDesktopPetChatBridge } from "./desktop/desktopPetChat";
import { resolveSurfaceHostMode } from "./surfaceHost";
import { useLocation } from "react-router-dom";
import CallOverlay from "../features/voice/CallOverlay";
import MonitorOverlay from "../features/monitor/MonitorOverlay";
import { MonitorDataHost } from "../features/monitor/MonitorDataHost";

const BrowserPage = lazy(() => import("../features/browser/BrowserPage"));
const DesktopPet = lazy(() => import("./desktop/DesktopPet"));

// Exported so the browser fixture exercises the actual global route listeners.
export function useBrowserNavigationEvents() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const detached = Boolean(currentDesktopWindowModule());
  useEffect(() => { const open = (event: Event) => { const url = (event as CustomEvent<{url:string}>).detail?.url; if (url) { const to = `/browser?url=${encodeURIComponent(url)}`; if (detached) void openDesktopWindow(to).catch(error=>console.error("Browser navigation failed",error)); else navigate(to); } }; window.addEventListener("yilian:open-browser", open); return () => window.removeEventListener("yilian:open-browser", open); }, [navigate,detached]);
  useEffect(() => {
    if (detached || !nativeBrowserAvailable() || pathname === "/browser/window") return;
    let active = true;
    const stops: Array<()=>void> = [];
    const register=(promise:Promise<()=>void>)=>void promise.then(unlisten=>{if(active)stops.push(unlisten);else unlisten();}).catch(()=>{});
    register(listenForBrowserOpened(tabId => { if (active) navigate(`/browser?tab=${encodeURIComponent(tabId)}`); }));
    register(listenForBrowserNewTab(()=>{if(active)navigate(`/browser?new=${crypto.randomUUID()}`);}));
    return () => { active = false; stops.forEach(stop=>stop()); };
  }, [detached, navigate, pathname === "/browser/window"]);
}

export default function AppRoot() {
  const { pathname } = useLocation();

  return pathname === "/floating/pet" ? <Suspense fallback={null}><DesktopPet /></Suspense> : <AppSurface />;
}

function AppSurface() {
  const { pathname } = useLocation();
  const main = !currentDesktopWindowModule();
  useBrowserNavigationEvents();
  useDesktopWorkbenchBridge(main && pathname !== "/browser/window" && !pathname.startsWith("/floating/"));
  useDesktopPetChatBridge(main && pathname !== "/browser/window" && !pathname.startsWith("/floating/"));
  if (pathname === "/browser/window") return <Suspense fallback={<RouteLoadingSurface />}><BrowserPage detached /></Suspense>;
  if (pathname === "/floating/call") return <CallOverlay />;
  if (pathname === "/floating/monitor") return <MonitorOverlay />;
  const mode = resolveSurfaceHostMode(import.meta.env.VITE_SURFACE_HOST as string | undefined);
  return <>{main && <MonitorDataHost />}{mode === "desktop-skeleton" ? <DesktopSurfaceSkeleton /> : <WorkspaceSurface />}</>;
}
