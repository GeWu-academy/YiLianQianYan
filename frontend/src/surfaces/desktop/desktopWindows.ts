import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

const modules = new Set(["chat", "workspaces", "knowledge", "memory", "settings", "logs", "agents", "automations", "capabilities", "connectors", "task-world", "system"]);

export function desktopWindowModule(route: string): string | null {
  const match = /^\/([^/?#]+)/.exec(route);
  return match && modules.has(match[1]) ? match[1] : null;
}

export function isNativeDesktop(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export const closeOnHomeKey = "yilian.desktop.close-on-home";
export const keepAwakeKey = "yilian.desktop.keep-awake";
export function isDesktopHome(route: string) {
  const path = route.split(/[?#]/, 1)[0];
  return path === "/" || path === "/desktop" || path === "/desktop/";
}

export function closeOnHome() {
  return localStorage.getItem(closeOnHomeKey) === "true";
}

export function currentDesktopWindowModule(): string | null {
  if (!isNativeDesktop()) return null;
  const label = getCurrentWebview().label;
  const id = label.startsWith("work-") ? label.slice(5) : "";
  return modules.has(id) ? id : null;
}

export interface DesktopWindowInfo {
  module: string;
  label: string;
  title: string;
  focused: boolean;
  minimized: boolean;
}

export async function openDesktopWindow(route: string, state?: unknown): Promise<void> {
  const owner = isDesktopHome(route) && closeOnHome() ? currentDesktopWindowModule() : null;
  // An incoming work-window handoff must not also close a local task in main.
  const navigation = owner ? { ...(typeof state === "object" ? state : {}), returningWorkWindow: owner } : state;
  await invoke<void>("desktop_window_open", { route, state: navigation });
  if (owner) await controlDesktopWindow(owner, "close");
}

export function listDesktopWindows(): Promise<DesktopWindowInfo[]> {
  return invoke("desktop_windows_list");
}

export function controlDesktopWindow(module: string, action: "focus" | "minimize" | "close"): Promise<void> {
  return invoke("desktop_window_control", { moduleId: module, action });
}

export async function onDesktopWindowsChanged(callback: () => void): Promise<UnlistenFn> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = await listen("desktop-windows:changed", () => {
    clearTimeout(timer);
    timer = setTimeout(callback, 60);
  });
  return () => { clearTimeout(timer); stop(); };
}

interface Navigation { route: string; state?: unknown }

export async function onDesktopNavigate(callback: (route: string, state?: unknown) => void): Promise<UnlistenFn> {
  const read = async () => {
    const pending = await invoke<Navigation | null>("desktop_window_navigation");
    if (pending) callback(pending.route, pending.state);
  };
  let previous = Promise.resolve();
  const consume = () => {
    const next = previous.then(read);
    previous = next.catch(() => {});
    return next;
  };
  const stop = await listen("desktop-windows:navigate", consume);
  try {
    await consume();
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
