import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import WorkbenchPageEdge, { edgeDepth, PAGE_DWELL } from "./WorkbenchPageEdge";
import type { Card, DesktopPage, Entry } from "./desktopWorkbenchApi";
import { cellAt } from "./useWorkbenchGestures";
import { MAX_CARDS_PER_PAGE } from "./workbenchGrid";
import { placeShortcuts } from "./WorkbenchShortcutPicker";
import { animateNextDrop, clearGridDrop, gridAt, previewGridDrop, type DropIntoGrid } from "./workbenchGridDrop";

type Options = {
  enabled: boolean; editing: boolean; systemPage: boolean; pages: DesktopPage[]; page?: DesktopPage; columns: number;
  select: (id: string) => void;
  add: (pageId: string, cards: Card[], sourceId: string) => void;
  notice: (text: string) => void;
  collect: DropIntoGrid;
};
type Drag = { origin: string; preview: string; entered: boolean; local: boolean; released: boolean; finishing: boolean; direction: number;
  latched: number; dwell: number; cancel: number; paths?: string[]; shortcuts?: Promise<Entry[]>; highlight?: HTMLElement };
const resolve = (paths: string[]) => invoke<Entry[]>("desktop_shortcuts_from_drop", { paths });
const same = (a: string[] | undefined, b: string[]) => a?.length === b.length && a.every((path, i) => path === b[i]);

export function useDesktopShortcutDrop(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const drag = useRef<Drag>();
  const [show, setShow] = useState(false);
  const [armed, setArmed] = useState(0);
  const canStart = options.enabled && options.pages.length > 1 && (options.systemPage || show);

  function start() {
    if (drag.current) return drag.current;
    const state = latest.current;
    if (!state.enabled || !state.page || (!state.systemPage && !state.page.cards.some(c=>c.kind==="grid"))) return;
    drag.current = { origin: state.page.id, preview: state.page.id, entered: false, local: false, released: false, finishing: false,
      direction: 0, latched: 0, dwell: 0, cancel: 0 };
    setShow(true);
    return drag.current;
  }
  function end(restore: boolean) {
    const s = drag.current;
    if (!s) return;
    clearTimeout(s.dwell); clearTimeout(s.cancel);
    if (s.highlight) clearGridDrop(s.highlight);
    drag.current = undefined;
    setArmed(0);
    setShow(false);
    if (restore && latest.current.page?.id === s.preview && s.preview !== s.origin) latest.current.select(s.origin);
  }
  function nativeDrag(active: boolean) {
    if (active) {
      if (drag.current?.released) end(true);
      const s = start();
      if (s) s.local = true;
      return;
    }
    const s = drag.current;
    if (!s || s.finishing) return;
    s.released = true;
    setArmed(0);
    s.direction = 0;
    clearTimeout(s.dwell);
    if (s.preview === s.origin) setShow(false);
    // Mouse-up can precede Wry's asynchronous OLE Drop event. The latter alone commits.
    clearTimeout(s.cancel);
    s.cancel = window.setTimeout(() => { if (drag.current === s && !s.finishing) end(true); }, 350);
  }

  useEffect(() => {
    if (!options.enabled || !window.__TAURI_INTERNALS__) return;
    let alive = true;
    let stop: (() => void) | undefined;
    function hover(s: Drag, point: {x:number; y:number}) {
      if (s.released) return;
      const targetGrid = gridAt(point, latest.current.page?.cards ?? []);
      if (s.highlight !== targetGrid?.element) {
        if (s.highlight) clearGridDrop(s.highlight);
        s.highlight = targetGrid?.element;
      }
      if (targetGrid) previewGridDrop(targetGrid,!targetGrid.element.hasAttribute("data-grid-can-drop"));
      const edge = edgeDepth();
      const direction = targetGrid ? 0 : point.y < edge ? -1 : point.y >= innerHeight - edge ? 1 : 0;
      if (direction !== s.latched) s.latched = 0;
      if (s.direction === direction) return;
      clearTimeout(s.dwell);
      s.direction = direction;
      setArmed(0);
      if (!direction || direction === s.latched) return;
      const pages = latest.current.pages;
      const index = pages.findIndex(p => p.id === s.preview);
      const target = index < 0 ? undefined : pages[index + direction];
      if (!target) return;
      setArmed(direction);
      s.dwell = window.setTimeout(async () => {
        const items = await s.shortcuts;
        if (!alive || drag.current !== s || s.direction !== direction || !s.entered || s.released || s.finishing || !items?.length) return;
        if (!latest.current.pages.some(p => p.id === target.id)) return;
        s.latched = direction; s.preview = target.id;
        setArmed(0);
        latest.current.select(target.id);
      }, PAGE_DWELL);
    }
    void getCurrentWindow().onDragDropEvent(async ({ payload }) => {
      if (!alive) return;
      if (payload.type === "leave") {
        const s = drag.current;
        if (!s || s.finishing) return;
        if (s.highlight) clearGridDrop(s.highlight);
        s.entered = false; s.direction = 0;
        setArmed(0);
        clearTimeout(s.dwell);
        if (!s.local || s.preview !== s.origin || s.released) {
          clearTimeout(s.cancel);
          s.cancel = window.setTimeout(() => { if (drag.current === s && !s.entered) end(true); }, 120);
        }
        return;
      }
      const point = { x: payload.position.x / window.devicePixelRatio, y: payload.position.y / window.devicePixelRatio };
      if (payload.type === "enter") {
        if (!payload.paths.some(p => /\.(lnk|url)$/i.test(p))) { end(true); return; }
        const s = drag.current ?? start();
        if (!s || s.finishing || s.released) return;
        clearTimeout(s.cancel);
        if (!same(s.paths, payload.paths)) {
          s.paths = payload.paths;
          s.shortcuts = resolve(payload.paths).catch(() => []);
        }
        s.entered = true;
        hover(s, point);
      } else if (payload.type === "over") {
        if (drag.current?.entered && !drag.current.finishing) hover(drag.current, point);
      } else {
        const s = drag.current, state = latest.current;
        const grid = gridAt(point,state.page?.cards ?? []);
        if (!s || !s.entered || s.finishing || (!grid && s.preview === s.origin) || state.page?.id !== s.preview) { end(true); return; }
        s.finishing = true;
        clearTimeout(s.dwell); clearTimeout(s.cancel);
        const at = cellAt(point);
        try {
          const entries = same(s.paths, payload.paths) ? await s.shortcuts : await resolve(payload.paths);
          const target = latest.current.page;
          if (!alive || drag.current !== s || !target || target.id !== s.preview) return;
          if (grid) {
            if (entries?.length && state.collect(target.id,grid.card.id,entries.map(entry=>entry.id),undefined,grid.slot))
              animateNextDrop(grid.element,point);
            return;
          }
          const existing = new Set(target.cards.filter(c => c.kind === "application" || c.kind === "game").map(c => c.resource_id));
          const ids = (entries ?? []).map(e => e.id).filter(id => !existing.has(id));
          if (!ids.length) { state.notice(entries?.length ? "这一页已有这些快捷方式" : "请选择桌面上的快捷方式"); return; }
          const cards = placeShortcuts(target, "application", ids, latest.current.columns, "", at);
          if (!cards || cards.length > MAX_CARDS_PER_PAGE) { state.notice("这一页放不下这些快捷方式"); return; }
          state.add(target.id, cards, s.origin);
          if (state.editing) state.notice("快捷方式已放到「"+target.name+"」，点完成保存");
        } catch (error) {
          if (alive) state.notice(String(error));
        } finally { if (drag.current === s) end(false); }
      }
    }).then(unsubscribe => { if (alive) stop = unsubscribe; else unsubscribe(); }).catch(() => {});
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) { e.preventDefault(); e.stopImmediatePropagation(); end(true); }
    };
    window.addEventListener("keydown", escape, true);
    return () => { alive = false; stop?.(); end(true); window.removeEventListener("keydown", escape, true); };
  }, [options.enabled]);

  const i = options.pages.findIndex(p => p.id === options.page?.id);
  const overlay = show && i >= 0 && <>
    {!options.systemPage && <div className="dw-native-drop-surface" data-desktop-region="" aria-hidden="true"/>}
    {[-1,1].map(direction => {
      const target = options.pages[i + direction];
      if (!target) return null;
      return <WorkbenchPageEdge key={direction} direction={direction} name={target.name} armed={armed === direction}/>;
    })}
  </>;
  return { canStart, nativeDrag, overlay };
}
