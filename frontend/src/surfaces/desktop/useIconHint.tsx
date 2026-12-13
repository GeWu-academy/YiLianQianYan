import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

function nameAnchor(node: EventTarget | null) {
  return node instanceof Element ? node.closest<HTMLElement>("[data-icon-name]") : null;
}

function needsHint(anchor: HTMLElement) {
  const root = anchor.closest(".dw-workbench");
  if (!root || root.matches('[data-card-moving="true"]') || root.querySelector(".dw-context, .dw-rail-panel")) return false;
  const label = anchor.matches("[data-slot-id]") ? anchor.querySelector(".dw-slot-label")
    : anchor.closest("[data-card]")?.querySelector(".dw-card-title");
  return !label || label.getClientRects().length === 0
    || label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1;
}

function Hint({ anchor }: { anchor: HTMLElement }) {
  const bubble = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bubble.current!;
    const rect = anchor.getBoundingClientRect();
    const x = rect.left + (rect.width - el.offsetWidth) / 2;
    const y = rect.top - el.offsetHeight - 5;
    el.style.left = Math.max(5, Math.min(x, innerWidth - el.offsetWidth - 5)) + "px";
    el.style.top = Math.max(5, y >= 5 ? y : Math.min(rect.bottom + 5, innerHeight - el.offsetHeight - 5)) + "px";
  });
  return <div className="dw-card-tooltip" role="tooltip" ref={bubble} data-desktop-region="">
    {anchor.dataset.iconName}
  </div>;
}

export function useIconHint(pageId: string | undefined, editing: boolean, visible: boolean) {
  const [active, setActive] = useState<HTMLElement | null>(null);
  const timer = useRef<number>();
  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    setActive(null);
  }, []);

  useLayoutEffect(clear, [pageId, editing, visible, clear]);
  useEffect(() => {
    // A pointerover can precede the scroll event that revealed its target.
    // A pending hover checks the actual pointer location after scrolling.
    const scroll = () => setActive(null);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };
    window.addEventListener("blur", clear);
    window.addEventListener("resize", clear);
    window.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", clear, true);
    document.addEventListener("scroll", scroll, true);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", clear);
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", clear, true);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [clear]);

  function hover(event: PointerEvent<HTMLDivElement>) {
    if (event.buttons || event.pointerType === "touch") return;
    const anchor = nameAnchor(event.target);
    if (!anchor || nameAnchor(event.relatedTarget) === anchor) return;
    clear();
    timer.current = window.setTimeout(() => {
      if (anchor.isConnected && anchor.matches(":hover") && needsHint(anchor)) setActive(anchor);
    }, 380);
  }
  function focus(target: HTMLElement) {
    clear();
    const anchor = nameAnchor(target);
    if (anchor && target.matches(":focus-visible") && needsHint(anchor)) setActive(anchor);
  }
  function leave(event: PointerEvent<HTMLDivElement>) {
    if (nameAnchor(event.relatedTarget) !== nameAnchor(event.target)) clear();
  }
  return {
    hover, focus, leave, clear,
    bubble: active?.isConnected && visible ? <Hint anchor={active}/> : null,
  };
}
