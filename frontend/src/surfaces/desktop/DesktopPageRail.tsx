import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp, Ellipsis, House, LayoutGrid, List, Plus } from "lucide-react";
import type { DesktopPage } from "./desktopWorkbenchApi";
import "./workbenchControls.css";

interface DesktopPageRailProps {
  pages: DesktopPage[];
  selected?: string;
  overlayOpen?: boolean;
  onPageMenu: (id: string, point: {x:number; y:number}) => void;
  onHome: () => void;
  onOrganize: () => void;
  dropTarget: string | null;
  addDisabled: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onMenu: (point: {x:number;y:number}) => void;
}

export default function DesktopPageRail({ pages, selected, dropTarget, overlayOpen, onPageMenu, onHome, onOrganize, addDisabled, onSelect, onAdd, onMenu }: DesktopPageRailProps) {
  const active = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const tools = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const hover = useRef<number>();
  const focusTools = useRef(false);
  const [expanded, expand] = useState<"hover" | "pinned" | null>(null);
  const [hint, setHint] = useState<{ text: string; position: number; page?: number }>();
  const [overflow, setOverflow] = useState({ before: false, after: false });
  const previous = useRef(selected);
  const [announcing, setAnnouncing] = useState(false);
  const destination = pages.find(page => page.id === dropTarget);
  const current = pages.findIndex(page => page.id === selected);
  const caption = destination ? `移到「${destination.name}」` : hint?.text ?? (announcing ? pages[current]?.name : undefined);
  const pageNumber = hint ? hint.page : current + 1;

  useLayoutEffect(() => {
    const button = active.current;
    const items = list.current;
    if (!items) return;
    function update() {
      if (!items) return;
      const before = items.scrollTop > 1;
      const after = items.scrollHeight - items.scrollTop > items.clientHeight + 1;
      setOverflow(current => current.before === before && current.after === after ? current : { before, after });
    }
    function reveal() {
      if (button && items) {
        const inner = items.getBoundingClientRect();
        const dot = button.getBoundingClientRect();
        if (dot.top < inner.top) items.scrollTop += dot.top - inner.top;
        else if (dot.bottom > inner.bottom) items.scrollTop += dot.bottom - inner.bottom;
      }
      update();
    }
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(items);
    items.addEventListener("scroll", update);
    return () => { resize.disconnect(); items.removeEventListener("scroll", update); };
  }, [selected, pages.length]);
  useEffect(() => {
    if (previous.current === selected) return;
    previous.current = selected;
    setAnnouncing(true);
    const timer = setTimeout(() => setAnnouncing(false), 950);
    return () => clearTimeout(timer);
  }, [selected]);

  function closeTools() {
    window.clearTimeout(hover.current);
    focusTools.current = false;
    expand(null);
  }

  useEffect(() => {
    closeTools();
    setHint(undefined);
    return () => window.clearTimeout(hover.current);
  }, [overlayOpen, selected, dropTarget]);

  useLayoutEffect(() => {
    if (!expanded || !focusTools.current) return;
    panel.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    focusTools.current = false;
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    function outside(event: PointerEvent) {
      if (!rail.current?.contains(event.target as Node)) closeTools();
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeTools();
      tools.current?.focus({ preventScroll: true });
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", closeTools);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", closeTools);
    };
  }, [expanded]);

  function openTools(keyboard: boolean) {
    window.clearTimeout(hover.current);
    setHint(undefined);
    if (keyboard && expanded) {
      panel.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    } else {
      focusTools.current = keyboard;
    }
    expand("pinned");
  }

  function run(action: () => void) {
    closeTools();
    tools.current?.focus({ preventScroll: true });
    action();
  }

  function showHint(button: HTMLButtonElement, text: string, page?: number) {
    const bounds = button.getBoundingClientRect();
    closeTools();
    setHint({ text, position: bounds.top + bounds.height / 2, page });
  }

  function scrollPages(direction: number) {
    const items = list.current;
    if (items) items.scrollBy(0, direction * Math.max(24, items.clientHeight - 24));
    setHint(undefined);
  }

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? pages.length - 1
      : event.key === "ArrowUp" ? (index + pages.length - 1) % pages.length
      : event.key === "ArrowDown" ? (index + 1) % pages.length : null;
    if (next === null) return;
    event.preventDefault();
    onSelect(pages[next].id);
    list.current?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
  }

  const actionName = "新建桌面页";
  const hasOverflow = overflow.before || overflow.after;
  return <>
    <nav className="dw-page-rail dw-rail-compact" aria-label="桌面分页" data-desktop-region="" ref={rail}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          closeTools();
          setHint(undefined);
        }
      }}
      onPointerEnter={() => window.clearTimeout(hover.current)}
      onPointerLeave={() => {
        window.clearTimeout(hover.current);
        setHint(undefined);
        hover.current = window.setTimeout(() => expand(current => current === "hover" ? null : current), 240);
      }}>
      {hasOverflow && <button type="button" className="dw-rail-step" disabled={!overflow.before}
        aria-label="向上滚动分页列表" onClick={() => scrollPages(-1)}><ChevronUp size={14} aria-hidden="true"/></button>}
      <div className="dw-page-list" data-page-drop-list="" ref={list} onScroll={()=>setHint(undefined)}>
        {pages.map((page, index) => (
          <button
            type="button"
            key={page.id}
            ref={page.id === selected ? active : undefined}
            aria-current={page.id === selected ? "page" : undefined}
            data-page-drop={page.id}
            data-drop-target={page.id === dropTarget}
            aria-label={page.name}
            aria-description={`第 ${index + 1} 页，共 ${pages.length} 页`}
            tabIndex={page.id === selected || (!selected && index === 0) ? 0 : -1}
            onClick={() => onSelect(page.id)}
            aria-haspopup="menu"
            onContextMenu={event => {
              event.preventDefault();
              event.stopPropagation();
              if (addDisabled) return;
              const rect = event.currentTarget.getBoundingClientRect();
              onPageMenu(page.id, { x: rect.left, y: rect.top });
            }}
            onPointerEnter={event => showHint(event.currentTarget, page.name, index + 1)}
            onFocus={event => showHint(event.currentTarget, page.name, index + 1)}
            onKeyDown={event => moveFocus(event, index)}
          >
            <span className="dw-page-dot" aria-hidden="true" />
          </button>
        ))}
      </div>
      {hasOverflow && <button type="button" className="dw-rail-step" disabled={!overflow.after}
        aria-label="向下滚动分页列表" onClick={() => scrollPages(1)}><ChevronDown size={14} aria-hidden="true"/></button>}
      {pages.length > 0 && <span className="dw-rail-divider" aria-hidden="true"/>}
      <button type="button" aria-label={actionName} disabled={addDisabled}
        onClick={onAdd} onPointerEnter={event=>showHint(event.currentTarget,actionName)}
        onFocus={event=>showHint(event.currentTarget,actionName)}>
        <Plus size={17} aria-hidden="true"/>
      </button>
      <button type="button" ref={tools} aria-label="桌面工具" aria-expanded={!!expanded}
        aria-controls={expanded ? panelId : undefined}
        onPointerEnter={event => {
          setHint(undefined);
          window.clearTimeout(hover.current);
          if (event.pointerType === "mouse" && !expanded && !overlayOpen) {
            hover.current = window.setTimeout(() => expand("hover"), 180);
          }
        }}
        onClick={event => expanded === "pinned" ? closeTools() : openTools(event.detail === 0)}
        onKeyDown={event => {
          if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
            event.preventDefault();
            openTools(true);
          }
        }}><Ellipsis size={16} aria-hidden="true"/></button>
      {expanded && <div className="dw-page-name dw-rail-panel" id={panelId} ref={panel} role="group"
        aria-label="桌面工具选项" data-desktop-region="" onKeyDown={event=>{
          if (event.key === "ArrowRight") {
            event.preventDefault();
            closeTools();
            tools.current?.focus({preventScroll:true});
          }
          if (!["Home","End","ArrowDown","ArrowUp"].includes(event.key)) return;
          event.preventDefault();
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }}>
        <button type="button" onClick={()=>run(onHome)}><House size={16} aria-hidden="true"/>管理台</button>
        <button type="button" onClick={()=>run(onOrganize)}><LayoutGrid size={16} aria-hidden="true"/>整理桌面图标</button>
        <button type="button" onClick={() => {
          const bounds = tools.current!.getBoundingClientRect();
          run(() => onMenu({x:bounds.left,y:bounds.top}));
        }}><List size={16} aria-hidden="true"/>桌面操作</button>
      </div>}
    </nav>
    {caption && !expanded && !overlayOpen && <div className="dw-page-name dw-page-caption" data-drop-preview={!!destination}
      style={{top: !destination && hint ? hint.position : undefined}} aria-hidden="true" data-desktop-region="">
      <span>{caption}</span>
      {!destination && pages.length > 1 && pageNumber != null && pageNumber > 0 &&
        <small>{pageNumber} / {pages.length}</small>}
    </div>}
  </>;
}
