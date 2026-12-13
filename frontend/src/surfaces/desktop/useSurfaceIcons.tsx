import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Modal } from "../../components/ui";
import type { Layout, Snapshot } from "./desktopWorkbenchApi";
import { DESKTOP_ROWS, initialDesktopLayout, pageOnMonitor } from "./workbenchGrid";
import { arrangeSurface, bindings, type SurfaceIcon } from "./surfaceIcons";
import { WindowPreferences } from "./WindowPreferences";

export function useSurfaceIcons(raw: Snapshot, monitor: string | null, monitors: string[], visible: boolean, columns: number) {
  const key = "yilian.surface." + raw.scope;
  const [enabled, setEnabled] = useState(() => localStorage.getItem(key) !== "off");
  const [hidden, setHidden] = useState<string[]>(() => (localStorage.getItem(key+".hidden") ?? "").split(",").filter(Boolean));
  const [entries, setEntries] = useState<SurfaceIcon[]>([]);
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!enabled || !visible || !window.__TAURI_INTERNALS__ || !navigator.userAgent.includes("Windows")) return;
    let alive = true;
    let running = false;
    async function scan() {
      if (running) return;
      running = true;
      try {
        const result = await invoke<SurfaceIcon[]>("desktop_surface_icons");
        if (alive) setEntries(old => JSON.stringify(old) === JSON.stringify(result) ? old : result);
      } catch {
        // When the desktop host is unavailable, leave Explorer in charge.
        if (alive) setEntries([]);
      } finally { running = false; }
    }
    void scan();
    const retry = window.setTimeout(scan, 1800);
    const poll = window.setInterval(scan, 30000);
    return () => { alive=false; clearTimeout(retry); clearInterval(poll); };
  }, [enabled,visible,monitor,version]);
  const managed = enabled && entries.length > 0;
  const first = pageOnMonitor(raw.layout.pages, monitor, monitors)[0];
  const layout = useMemo(() => {
    const base = initialDesktopLayout(raw.layout, raw.revision, columns);
    if (!managed) return {...base, pages:base.pages.map(p=>({...p,cards:p.cards.filter(c=>!c.id.startsWith("win-"))}))};
    return arrangeSurface(base,first?.id,entries,columns,DESKTOP_ROWS,hidden);
  }, [raw.layout,raw.revision,first?.id,managed,entries,columns,hidden]);
  const snapshot = useMemo(() => {
    if (!managed) return raw;
    const ids = new Set(entries.map(entry => entry.id));
    return {...raw, catalog:{...raw.catalog,shortcuts:[...entries,...(raw.catalog.shortcuts ?? []).filter(item=>!ids.has(item.id))]}};
  }, [raw,entries,managed]);
  const storeHidden = useCallback((ids: string[]) => {
    localStorage.setItem(key+".hidden",ids.join(","));
    setHidden(ids);
  }, [key]);
  function saved(next: Layout) {
    if (!managed) return;
    const before = bindings(layout), after = bindings(next);
    const removed = entries.filter(icon=>before.has(icon.id) && !after.has(icon.id)).map(icon=>icon.id);
    const updated = [...new Set([...hidden,...removed])].filter(id=>!after.has(id));
    if (updated.join(",") !== hidden.join(",")) storeHidden(updated);
  }
  return { snapshot, layout, managed, saved, settings: (close:()=>void, editing:boolean) =>
    <Modal open title="桌面偏好" layout="compact" onClose={close}
      footer={<Button size="sm" onClick={close}>关闭</Button>}>
      <div className="dw-preferences">
        <label>自动排列 Windows 桌面图标
          <input type="checkbox" role="switch" disabled={editing} checked={enabled} onChange={event=>{
            const on=event.target.checked;
            localStorage.setItem(key,on ? "on":"off");
            setEnabled(on);
          }}/>
        </label>
        <p>{editing ? "完成编辑后可更换桌面显示方式。" : managed ? "已接管当前屏幕。关闭后显示系统原有排列。" :
          enabled ? "等待 Windows 提供桌面图标，当前保留系统桌面。" : "正在使用系统原有图标。"}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!enabled || editing} onClick={()=>refresh(n=>n+1)}>刷新图标</Button>
          <Button size="sm" variant="secondary" disabled={!enabled || editing || !hidden.length}
            onClick={()=>storeHidden([])}>恢复已移除图标{hidden.length ? " ("+hidden.length+")" : ""}</Button>
        </div>
        <WindowPreferences/>
      </div>
    </Modal> };
}
