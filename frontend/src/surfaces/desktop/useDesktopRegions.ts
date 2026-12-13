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
  payload: { regions: ReturnType<typeof collectRegions>; launchGrids: ReturnType<typeof collectRegions>; viewportWidth: number; viewportHeight: number; privatePage: boolean; menuOpen: boolean; wheelPages: boolean; wheelIcons: boolean; nativeIconDrag: boolean };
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
            console.error("Failed to update desktop card regions", error);
          },
        )
        .finally(() => {
          inFlight = undefined;
          flush();
        });
    }

    const publish = () => {
      const fullscreen = !!surface.querySelector('[data-desktop-fullscreen="true"]');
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
      const privatePage = !!surface.querySelector('[data-desktop-private-page="true"]');
      const menuOpen = !!surface.querySelector('.dw-context[role="menu"], [data-card-settings], .dw-style-panel');
      const wheelPages = !!surface.querySelector('[data-desktop-wheel-pages="true"]:not([data-card-moving="true"])') && !menuOpen;
      const wheelIcons = isVisible.current && !menuOpen
        && !!surface.querySelector('[data-desktop-wheel-icons="true"]:not([data-card-moving="true"])');
      const nativeIconDrag = !menuOpen && !!surface.querySelector('[data-native-drop-enabled="true"]');
      const launchGrids = menuOpen || !isVisible.current || document.querySelector(modalSelector)
        ? [] : collectRegions([...surface.querySelectorAll<HTMLElement>("[data-grid-can-drop]")], viewportWidth, viewportHeight);
      const payload = { regions, launchGrids, viewportWidth, viewportHeight, privatePage, menuOpen, wheelPages, wheelIcons, nativeIconDrag };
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

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "data-desktop-fullscreen", "data-desktop-region", "data-desktop-private-page", "data-desktop-wheel-pages", "data-desktop-wheel-icons", "data-card-moving", "data-native-drop-enabled", "data-grid-can-drop"],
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
