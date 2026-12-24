import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Point } from "./WorkbenchMenu";
import type { PlacementAnchor } from "./workbenchGrid";
import { domWheelUnits, PageWheel } from "./pageWheel";

type Gesture = { kind: "menu"; x: number; y: number } | { kind: "toggle" | "dismiss" } | { kind: "page" | "wheel" | "icon_wheel"; delta: number } | {kind: "native_drag"; active: boolean};
type Callbacks = {
  menu: (point: Point) => void;
  toggle: () => void;
  dismiss?: () => void;
  page: (delta: number) => void;
  onIconWheel: (steps: number) => void;
  onIconWheelError?: (message: string) => void;
  nativeDrag: (active: boolean) => void;
};

const modeOverlayOpen = () => !!document.querySelector(".dw-context,.dw-rail-panel,[role=dialog],[role=alertdialog]");
const beyondClick = (start: Point, event: React.MouseEvent) =>
  Math.max(Math.abs(event.clientX - start.x), Math.abs(event.clientY - start.y)) >= 4;

export function endOfVisibleRows(panel: HTMLElement, gridTop: number, pitch: number, gap: number) {
  const bottom = panel.getBoundingClientRect().bottom - parseFloat(getComputedStyle(panel).paddingBottom);
  const visible = Math.max(0, Math.floor((bottom - gridTop + gap + 0.25) / pitch));
  const grid = panel.dataset.gridPage === "true" && panel.querySelector<HTMLElement>(":scope > .dw-grid");
  return grid ? Math.min(visible, Math.round((grid.getBoundingClientRect().height + gap) / pitch)) : visible;
}

export function cellAt(point: Point): PlacementAnchor | undefined {
  const grid = document.querySelector<HTMLElement>(".dw-scroll > .dw-grid");
  const panel = grid?.parentElement;
  if (!grid || !panel) return;
  const rect = grid.getBoundingClientRect();
  const style = getComputedStyle(grid);
  const columns = Number(style.getPropertyValue("--dw-columns"));
  const column = (rect.width + parseFloat(style.columnGap)) / columns;
  const row = parseFloat(style.gridAutoRows) + parseFloat(style.rowGap);
  if (!(column>0 && row>0)) return;
  const bounds = panel.getBoundingClientRect();
  const endRow = endOfVisibleRows(panel, rect.top, row, parseFloat(style.rowGap));
  return {
    x: Math.max(0, Math.min(columns-1, Math.floor((point.x - rect.left) / column))),
    y: Math.max(0, Math.min(endRow-1, Math.floor((point.y - rect.top) / row))),
    firstRow: Math.max(0, Math.ceil((bounds.top - rect.top) / row)),
    endRow,
  };
}

export function useWorkbenchGestures(callbacks: Callbacks) {
  const latest = useRef(callbacks);
  latest.current = callbacks;
  const wheel = useRef(new PageWheel());
  const icons = useRef(new PageWheel());
  const iconRequests = useRef<number[]>([]);
  const resizingNative = useRef(false);
  const live = useRef(false);
  const middle = useRef<Point>();
  const dragging = () => !!document.querySelector('[data-card-moving="true"],[data-slot-dragging="true"],.dw-card[data-dragging="true"]');
  const canTurn = () => !!document.querySelector('.dw-workbench[data-desktop-wheel-pages="true"]:not([data-card-moving="true"])');
  const iconPage = () => document.querySelector<HTMLElement>('.dw-workbench[data-desktop-wheel-icons="true"]:not([data-card-moving="true"])');
  async function resizeNativeIcons() {
    if (resizingNative.current) return;
    resizingNative.current = true;
    try {
      while (iconRequests.current.length && live.current && iconPage()?.dataset.desktopPrivatePage === "false") {
        const steps = iconRequests.current.shift()!;
        await invoke("desktop_workbench_step_icon_size", { steps });
      }
    } catch (cause) {
      if (live.current) latest.current.onIconWheelError?.(String(cause));
    } finally {
      resizingNative.current = false;
      iconRequests.current = [];
    }
  }
  function resizeIcons(units: number) {
    const page = iconPage();
    if (!page) { icons.current.reset(); return; }
    const steps = icons.current.consume(units, performance.now());
    if (!steps) return;
    if (page.dataset.managedIcons==="true" || page.dataset.desktopPrivatePage === "true" || !window.__TAURI_INTERNALS__) {
      latest.current.onIconWheel(steps);
    } else {
      const queued = iconRequests.current;
      const last = queued.length - 1;
      if (Math.sign(queued[last]) === Math.sign(steps)) queued[last] += steps;
      else queued.push(steps);
      void resizeNativeIcons();
    }
  }
  function turn(units: number) {
    if (!canTurn() || document.querySelector(".dw-style-panel")) { wheel.current.reset(); return; }
    const steps = wheel.current.consume(units, performance.now());
    if (steps) latest.current.page(steps);
  }
  function dispatch(gesture: Gesture) {
    if (gesture.kind !== "wheel" && gesture.kind !== "page") wheel.current.reset();
    if (gesture.kind !== "icon_wheel") icons.current.reset();
    if (gesture.kind === "dismiss") latest.current.dismiss?.();
    else if (gesture.kind === "native_drag") latest.current.nativeDrag(gesture.active);
    else if (dragging()) { wheel.current.reset(); return; }
    else if (gesture.kind === "toggle") {
      if (!modeOverlayOpen()) latest.current.toggle();
    }
    else if (gesture.kind === "menu") latest.current.menu({
      x: gesture.x / window.devicePixelRatio,
      y: gesture.y / window.devicePixelRatio,
    });
    else if (gesture.kind === "wheel") turn(-gesture.delta);
    else if (gesture.kind === "icon_wheel") resizeIcons(gesture.delta);
    else if (gesture.kind === "page" && canTurn()) latest.current.page(gesture.delta);
  }
  useEffect(() => {
    live.current = true;
    if (!window.__TAURI_INTERNALS__) return () => { live.current = false; };
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<Gesture>("desktop-workbench:gesture", ({ payload })=>dispatch(payload))
      .then(unlisten=>{ if (disposed) unlisten(); else stop=unlisten; })
      .catch(()=>undefined);
    return () => {
      live.current = false;
      disposed = true;
      iconRequests.current = [];
      stop?.();
    };
  }, []);
  useEffect(() => {
    const reset = () => { wheel.current.reset(); icons.current.reset(); };
    function handleWheel(event: WheelEvent) {
      middle.current = undefined;
      if ((event.ctrlKey || event.shiftKey) && dragging()) { event.preventDefault(); reset(); return; }
      const delta = event.deltaY || (event.shiftKey ? event.deltaX : 0);
      if (event.defaultPrevented || event.ctrlKey === event.shiftKey || event.altKey || event.metaKey || event.buttons !== 0 || !delta ||
          document.querySelector(".dw-style-panel") ||
          (event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable="true"],[role="dialog"],[role="menu"]'))) {
        reset();
        return;
      }
      const units = domWheelUnits(delta, event.deltaMode);
      if (event.shiftKey) {
        wheel.current.reset();
        if (!iconPage()) { icons.current.reset(); return; }
        event.preventDefault();
        resizeIcons(-units);
        return;
      }
      icons.current.reset();
      if (!canTurn()) { wheel.current.reset(); return; }
      event.preventDefault();
      turn(units);
    }
    window.addEventListener("wheel",handleWheel,{passive:false});
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("wheel",handleWheel);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  },[]);
  return {
    // Decide on pointerdown, before the same click dismisses an open settings panel.
    onPointerDownCapture(event: React.PointerEvent<HTMLElement>) {
      if (event.button === 0) delete event.currentTarget.dataset.suppressLaunch;
      middle.current = undefined;
      if (event.button !== 1 || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || dragging() || modeOverlayOpen()) return;
      const target = event.target as HTMLElement;
      if (target.closest(".dw-page-rail,.dw-edit-bar,.dw-avoidance,.dw-scroll-controls,.dw-alert,.dw-card-bottom,.dw-resize-corner,input,select,textarea")) return;
      middle.current = {x:event.clientX, y:event.clientY};
    },
    onClickCapture(event: React.MouseEvent<HTMLElement>) {
      // A cancelled drag may end over its starting shortcut. Keyboard activation
      // has detail zero and is independent of the previous pointer gesture.
      if (event.detail && event.currentTarget.dataset.suppressLaunch && (event.target as Element).closest(".dw-open-card, .dw-drag-surface, [data-slot-id]")) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onMouseDownCapture(event: React.MouseEvent) {
      if (event.button === 1 && middle.current) event.preventDefault();
    },
    onPointerMoveCapture(event: React.PointerEvent) {
      if (middle.current && beyondClick(middle.current, event)) middle.current = undefined;
    },
    onAuxClick(event: React.MouseEvent) {
      if (event.button !== 1 || !middle.current) return;
      const start = middle.current;
      middle.current = undefined;
      event.preventDefault();
      if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || beyondClick(start, event)) return;
      dispatch({kind:"toggle"});
    },
    onContextMenu(event: React.MouseEvent) {
      if (dragging() || event.shiftKey || (event.target as HTMLElement).closest("article,button,input,select,textarea,[role=dialog],[role=menu],.dw-group-heading")) return;
      event.preventDefault();
      latest.current.menu({x:event.clientX,y:event.clientY});
    },
  };
}
