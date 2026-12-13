import { useEffect, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { showToast } from "../../components/ui/CyreneToast";
import { closeOnHomeKey, isNativeDesktop, keepAwakeKey } from "./desktopWindows";
import "./desktopStylePopover.css";

const eventName = "yilian:window-preference";

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(eventName, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(eventName, update);
  };
}

function usePreference(key: string) {
  return useSyncExternalStore(subscribe, () => localStorage.getItem(key) === "true", () => false);
}

function save(key: string, checked: boolean) {
  localStorage.setItem(key, String(checked));
  window.dispatchEvent(new Event(eventName));
}

// The desktop widget and main WebView share preferences, but only main owns the
// Windows power request. Serialize toggles so a late reply cannot reverse a newer choice.
export function useScreenAwakePreference() {
  const enabled = usePreference(keepAwakeKey);
  const applied = useRef(false);
  const pending = useRef(Promise.resolve());
  useEffect(() => {
    if (!isNativeDesktop() || getCurrentWebview().label !== "main") return;
    pending.current = pending.current.then(async () => {
      if (enabled === applied.current || enabled !== (localStorage.getItem(keepAwakeKey) === "true")) return;
      try {
        await invoke<void>("desktop_keep_screen_awake", { enabled });
        applied.current = enabled;
      } catch (error) {
        if (enabled !== (localStorage.getItem(keepAwakeKey) === "true")) return;
        save(keepAwakeKey, applied.current);
        showToast("屏幕常亮设置未生效，" + String(error), "error");
      }
    });
  }, [enabled]);
}

export function WindowPreferences() {
  const close = usePreference(closeOnHomeKey);
  const awake = usePreference(keepAwakeKey);
  const native = isNativeDesktop();
  return <fieldset className="dw-style-checks min-w-0 text-[13px] text-[var(--text-primary)]">
    <legend className="sr-only">工作窗口</legend>
    <label className="flex min-h-7 items-center justify-between gap-3">
      返回主页时关闭上一个工作窗口
      <input type="checkbox" role="switch" className="shrink-0 cursor-pointer"
        checked={close} onChange={event => save(closeOnHomeKey, event.target.checked)}/>
    </label>
    <label className="flex min-h-7 items-center justify-between gap-3">
      保持屏幕常亮
      <input type="checkbox" role="switch" className="shrink-0 cursor-pointer disabled:cursor-default disabled:opacity-50"
        checked={awake} disabled={!native} onChange={event => save(keepAwakeKey, event.target.checked)}/>
    </label>
    <p className="text-xs leading-5 text-[var(--text-secondary)]">
      {native ? "常亮仅在忆涟千言运行时生效，可能增加耗电。" : "屏幕常亮需要 Windows 桌面客户端。"}
    </p>
  </fieldset>;
}
