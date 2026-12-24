import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isNativeDesktop } from "./desktopWindows";
import "./desktopStylePopover.css";

export default function AutostartSetting() {
  const supported = isNativeDesktop() && navigator.userAgent.includes("Windows");
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  const sync = useCallback(async (next?: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const actual = await invoke<boolean>("desktop_autostart", { enabled: next ?? null });
      setEnabled(actual);
      setError("");
    } catch (cause) {
      setError(String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!supported) return;
    const refresh = () => void sync();
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [supported, sync]);

  const hint = !supported ? "仅适用于 Windows 桌面客户端" :
    enabled === undefined ? (error ? "启动项状态未知" : "正在读取 Windows 启动项…") :
    enabled ? "已添加到启动项，登录 Windows 后自动打开忆涟千言" : "登录 Windows 后自动打开忆涟千言";
  return <div className="settings-overview-entry settings-autostart">
    <label className="flex items-center justify-between gap-3">
      <span>开机自启动<small id="startup-hint" role="status">{hint}</small></span>
      <input type="checkbox" role="switch" aria-label="开机自启动" aria-describedby="startup-hint"
        className="cursor-pointer disabled:cursor-default disabled:opacity-50"
        checked={enabled === true} disabled={!supported || busy || enabled === undefined}
        onChange={event => void sync(event.target.checked)}/>
    </label>
    {error && <p role="alert" className="mt-2 text-xs font-normal text-[var(--danger-fg)]">
      {error} <button type="button" className="underline" disabled={busy} onClick={() => void sync()}>重新读取</button>
    </p>}
  </div>;
}
