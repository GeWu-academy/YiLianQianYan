import {iconFailure} from "./DesktopIconMode";
import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useRef, type RefObject } from "react";

const regionSelector = "[data-desktop-region]";
const scrollSelector = "[data-desktop-scroll]";
const modalSelector = '.shared-dialog[aria-modal="true"]';
const portalSelector = `${modalSelector}, [role="tooltip"]`;

type Bounds = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

function intersection(a: Bounds, b: Bounds): Bounds {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function scrollBounds(panel: HTMLElement): Bounds {
  const rect = panel.getBoundingClientRect();
  const left = rect.left + panel.clientLeft;
  const top = rect.top + panel.clientTop;
  return { left, top, right: left + panel.clientWidth, bottom: top + panel.clientHeight };
}

function collectRegions(elements: HTMLElement[], width: number, height: number) {
  const viewport = { left: 0, top: 0, right: width, bottom: height };
  const panels = new Map<HTMLElement, Bounds>();
  const bounds = elements.map((el) => {
    const rect = el.getBoundingClientRect();
    const panel = el.closest<HTMLElement>(scrollSelector);
    if (!panel) return rect;
    const clip = panels.get(panel) ?? scrollBounds(panel);
    panels.set(panel, clip);
    return intersection(rect, clip);
  });
  return bounds.flatMap((rect) => {
    const { left, top, right, bottom } = intersection(rect, viewport);
    return right > left && bottom > top ? [{ x: left, y: top, width: right - left, height: bottom - top }] : [];
  });
}

type Measurement = {
  key: string;
  payload: { regions: ReturnType<typeof collectRegions>; launchGrids: ReturnType<typeof collectRegions>; viewportWidth: number; viewportHeight: number; privatePage: boolean; managedIcons:boolean; inputReady:boolean; blankPage:boolean; menuOpen: boolean; wheelPages: boolean; wheelIcons: boolean; nativeIconDrag: boolean };
};

export function useDesktopRegions(ref: RefObject<HTMLElement>, visible: boolean) {
  const refresh = useRef<() => void>();
  const isVisible = useRef(visible);
  isVisible.current = visible;
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!surface || !window.__TAURI_INTERNALS__) return;
    let active = true;
    let scheduled = false;
    let visibility = 0;
    let applied: string | undefined;
    let inFlight: Measurement | undefined;
    let pending: Measurement | undefined;
    const observed = new Set<HTMLElement>();
    const resize = new ResizeObserver(schedule);

    function flush() {
      if (!active || inFlight || !pending) return;
      const measurement = pending;
      pending = undefined;
      if (measurement.key === applied) return;
      inFlight = measurement;
      void invoke("desktop_workbench_regions", measurement.payload)
        .then(
          () => { applied = measurement.key; },
          (error) => {
            applied = undefined;
            if(active&&measurement.payload.managedIcons)window.dispatchEvent(new Event(iconFailure));
            console.error("Failed to update desktop card regions", error);
          },
        )
        .finally(() => {
          inFlight = undefined;
          flush();
        });
    }

    const publish = () => {
      // The Explorer-backed page must keep unrelated native icons clickable.
      // A managed page already owns its wallpaper during a held gesture.
      const dragging = !!surface.querySelector('[data-card-moving="true"]');
      const privatePage = !!surface.querySelector('[data-desktop-private-page="true"]');
      const inputReady=isVisible.current&&!!surface.querySelector(".dw-workbench");
      // Menus, edit controls and toasts aren't replacements for Explorer.
      const blankPage=inputReady&&!!surface.querySelector('[data-blank-page="true"]');
      const managedIcons=inputReady&&!!surface.querySelector('[data-managed-icons="true"]')&&
        (blankPage||!!surface.querySelector('.dw-scroll :is([data-card],.md-desk)'));
      const fullscreen = (dragging && privatePage) || !!surface.querySelector('[data-desktop-fullscreen="true"]');
      const elements = fullscreen ? [] : [
        ...surface.querySelectorAll<HTMLElement>(regionSelector),
        // The desktop widget is its own WebView. Shared dialogs render in document.body.
        ...Array.from(document.body.querySelectorAll<HTMLElement>(portalSelector)).filter(el => !surface.contains(el)),
      ];
      const current = new Set([surface, ...surface.querySelectorAll<HTMLElement>(scrollSelector), ...elements]);
      for (const element of observed) {
        if (!current.has(element)) {
          resize.unobserve(element);
          observed.delete(element);
        }
      }
      for (const element of current) {
        if (!observed.has(element)) {
          resize.observe(element);
          observed.add(element);
        }
      }
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const regions = fullscreen ? [{ x: 0, y: 0, width: viewportWidth, height: viewportHeight }]
        : collectRegions(elements, viewportWidth, viewportHeight);
      if (dragging && !privatePage) {
        const ghost = surface.querySelector<HTMLElement>(".dw-move-ghost");
        if (ghost) {
          const rect=ghost.getBoundingClientRect();
          const x=Math.max(0,Math.floor(rect.left/64)*64-64);
          const y=Math.max(0,Math.floor(rect.top/64)*64-64);
          const width=Math.min(viewportWidth-x,rect.width+192);
          const height=Math.min(viewportHeight-y,rect.height+192);
          if(width>0 && height>0) regions.push({x,y,width,height});
        }
      }
      const menuOpen = !!surface.querySelector('.dw-context[role="menu"], [data-card-settings], .dw-style-panel');
      const wheelPages = !!surface.querySelector('[data-desktop-wheel-pages="true"]:not([data-card-moving="true"])') && !menuOpen;
      const wheelIcons = isVisible.current && !menuOpen
        && !!surface.querySelector('[data-desktop-wheel-icons="true"]:not([data-card-moving="true"])');
      const nativeIconDrag = !menuOpen && !!surface.querySelector('[data-native-drop-enabled="true"]');
      const launchGrids = dragging || menuOpen || !isVisible.current || document.querySelector(modalSelector)
        ? [] : collectRegions([...surface.querySelectorAll<HTMLElement>("[data-grid-can-drop]")], viewportWidth, viewportHeight);
      const payload = { regions, launchGrids, viewportWidth, viewportHeight, privatePage, managedIcons, inputReady, blankPage, menuOpen, wheelPages, wheelIcons, nativeIconDrag };
      const key = `${visibility}:${JSON.stringify(payload)}`;
      pending = inFlight?.key === key ? undefined : { key, payload };
      flush();
    };
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      // Occluded WebViews can stop requesting frames while their native region still needs to change.
      queueMicrotask(() => {
        scheduled = false;
        if (active) publish();
      });
    }

    const mutations = new MutationObserver(changes=>{
      // The shared desktop only needs a new region when the ghost crosses a tile.
      if (changes.every(({target,attributeName}) => {
        if (!(target instanceof Element)) return false;
        if (attributeName === "style" && target.matches(".dw-move-ghost,.dw-lens,.dw-motion-wall")) return true;
        return (attributeName === "style" || attributeName === "data-drag-tile") &&
          target.matches(".dw-move-ghost,.dw-move-cell") &&
          !!target.closest('[data-desktop-private-page="true"]');
      })) return;
      schedule();
    });
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "data-drag-tile", "data-desktop-fullscreen", "data-desktop-region", "data-desktop-private-page", "data-managed-icons", "data-blank-page", "data-page", "data-desktop-wheel-pages", "data-desktop-wheel-icons", "data-card-moving", "data-native-drop-enabled", "data-grid-can-drop"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("animationend", schedule, true);
    refresh.current = () => {
      visibility++;
      schedule();
    };
    return () => {
      active = false;
      refresh.current = undefined;
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("animationend", schedule, true);
    };
  }, [ref]);
  useLayoutEffect(() => refresh.current?.(), [visible]);
}
