import { forwardRef, useImperativeHandle, useLayoutEffect, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import WorkbenchPageEdge, { edgeDepth, PAGE_DWELL } from "./WorkbenchPageEdge";
import { endOfVisibleRows } from "./useWorkbenchGestures";
import type { Card, DesktopPage, Snapshot } from "./desktopWorkbenchApi";
import { commitScreenPlacement, describeCard, isShortcut, MAX_ROWS, placementError, projectCards, swapShortcutCells } from "./workbenchGrid";
import { planPageTransfer } from "./workbenchDraft";
import { previewSlot } from "./useGridIconMove";
import ShortcutArtwork from "./ShortcutArtwork";
import type { IconOccupancy } from "./WorkbenchGridView";
import { animateNextDrop, clearGridDrop, gridAt, previewGridDrop, type DropIntoGrid } from "./workbenchGridDrop";
import "./workbenchCardMove.css";

type Bounds = { left: number; top: number; width: number; height: number };
type Landing = { card: Card; box: Bounds; issue: string; swap?: DesktopPage };
type Edge = { direction: number; page: DesktopPage; x: number };
type Preview = { card: Card; ghost: Bounds; landing?: Landing; edge?: Edge };
type Props = {
  page?: DesktopPage; pages: DesktopPage[]; columns: number; snapshot: Snapshot;
  editing: boolean; busy: boolean; scroll: RefObject<HTMLDivElement>; avoidance?: IconOccupancy;
  onSelect: (id: string) => void; onMove: (page: DesktopPage) => void;
  onDrop: (card: Card, destinationId: string, sourceId: string, gridId?: string) => void;
  onCollect: DropIntoGrid;
  onHover: (id: string | null) => void; onNotice: (message: string) => void;
};

const ghostTransform=(x:number,y:number)=>`translate3d(${x}px,${y}px,0)`;

function scrollNearEdge(pane: HTMLElement, y: number, edge: number) {
  const bounds = pane.getBoundingClientRect();
  const up = y - bounds.top - edge, down = y - bounds.bottom + edge;
  const before = pane.scrollTop;
  if (up < 0) pane.scrollTop -= Math.min(12, -up / 3);
  else if (down > 0) pane.scrollTop += Math.min(12, down / 3);
  return pane.scrollTop !== before;
}

function hitsDesktopIcon(box: Bounds, occupancy?: IconOccupancy) {
  if (!occupancy) return false;
  const { origin, scale, areas } = occupancy;
  const left = origin.x + box.left * scale, top = origin.y + box.top * scale;
  return areas.some(area => left < area.x + area.width && left + box.width * scale > area.x
    && top < area.y + area.height && top + box.height * scale > area.y);
}

/** The workbench, unlike a page or card, remains mounted throughout a held pointer gesture. */
export function useWorkbenchCardMove(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const stop = useRef<(restore: boolean) => void>();
  const layer = useRef<MoveLayerHandle>(null);
  const show = (preview?: Preview) => layer.current?.show(preview);
  useEffect(() => () => stop.current?.(false), []);
  useEffect(() => { if (props.busy) stop.current?.(true); }, [props.busy]);
  useEffect(() => () => stop.current?.(true), [props.editing, props.snapshot.revision]);

  function begin(event: ReactPointerEvent<HTMLElement>, stored: Card, display: Card, gridId?: string) {
    const article = event.currentTarget.closest("article");
    const board = article?.closest<HTMLElement>(".dw-workbench");
    const source = latest.current.page;
    if (!source || !board || !article || !event.isPrimary || event.button !== 0 || props.busy) return;
    // A WebView may never receive the old pointerup when Explorer takes capture.
    stop.current?.(true);
    const button: HTMLElement = event.currentTarget;
    const sourceGrid = gridId ? source.cards.find(card => card.id === gridId) : undefined;
    const origin = (gridId ? button : article).getBoundingClientRect();
    const start = {x: event.clientX, y: event.clientY}, point = { ...start };
    const grab = {x: point.x - origin.left, y: point.y - origin.top};
    const pointerId = event.pointerId;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let viewing = source.id, dragging = false, frame = 0, timer = 0, railId: string | null = null;
    let armed: Edge | undefined, latched = 0;
    let landing: Landing | undefined;
    let collection: ReturnType<typeof gridAt>;
    let collectionIssue = "";
    let projected: {page: DesktopPage; columns:number; cards:Card[]} | undefined;
    let previewKey="";
    if (event.pointerType==="mouse") event.preventDefault();
    // Leave the native click targeted at the button until the drag threshold.
    if(!button.isConnected) return;
    button.setPointerCapture(pointerId);

    function finish(restore: boolean) {
      stop.current = undefined;
      controller.abort();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (restore || dragging) board!.dataset.suppressLaunch = "true";
      if (board!.hasPointerCapture(pointerId)) board!.releasePointerCapture(pointerId);
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
      if (dragging && document.activeElement===button) button.blur();
      delete board!.dataset.cardMoving;
      delete article!.dataset.moveSource;
      delete button.dataset.slotDragging;
      if (collection) clearGridDrop(collection.element);
      show(undefined);
      if (railId) latest.current.onHover(null);
      if (restore && viewing !== source!.id) latest.current.onSelect(source!.id);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; track(true); });
    }
    function edgeAt(direction: number, state: Props) {
      if (latched === direction) return;
      const i = state.pages.findIndex(item => item.id === viewing);
      const next = i === -1 ? undefined : state.pages[i + direction];
      if (next) return {direction, page: next, x: point.x};
    }
    function arm(next: Edge | undefined) {
      if (next?.page.id === armed?.page.id) return;
      window.clearTimeout(timer);
      armed = next;
      if (!next) return;
      timer = window.setTimeout(() => {
        latched = next.direction;
        viewing = next.page.id;
        armed = undefined;
        landing = undefined;
        latest.current.onSelect(viewing);
        schedule();
      }, PAGE_DWELL);
    }
    function track(canScroll: boolean) {
      const state = latest.current;
      const panel = state.scroll.current;
      if (!panel || !state.page || !dragging) return;
      if (state.page.id !== viewing || panel.dataset.page !== viewing) { landing = undefined; return; }
      const hit = document.elementFromPoint(point.x, point.y);
      if (collection) clearGridDrop(collection.element);
      collection = isShortcut(stored.kind) && stored.resource_id ? gridAt(point, state.page.cards, stored.id) : undefined;
      collectionIssue = "";
      if (collection) {
        if (sourceGrid) collectionIssue = previewSlot(collection, sourceGrid, stored.resource_id!, viewing === source!.id) ?? "";
        else {
          const ids = collection.card.shortcuts ?? [];
          collectionIssue = ids.includes(stored.resource_id!) ? "这个格子里已有该图标" :
            ids.length >= collection.card.w * collection.card.h ? "这个格子已满" : "";
          previewGridDrop(collection,!!collectionIssue);
        }
      }
      const rail = hit?.closest<HTMLElement>("[data-page-drop-list]");
      const overPage = hit?.closest<HTMLElement>("[data-page-drop]")?.dataset.pageDrop ?? null;
      if (overPage !== railId) { railId = overPage; state.onHover(railId === viewing ? null : railId); }
      const band = edgeDepth();
      const inside = point.x >= 0 && point.x < innerWidth && point.y >= 0 && point.y < innerHeight;
      const direction = point.y < band ? -1 : point.y >= innerHeight - band ? 1 : 0;
      if (direction !== latched) latched = 0;
      const next = inside && direction && !rail && !collection ? edgeAt(direction, state) : undefined;
      arm(next);
      // The outer band turns the page. Just inside it the same drag can scroll a long page.
      if (canScroll && inside && !next && !latched && !collection && scrollNearEdge(rail ?? panel, point.y, rail ? 24 : 80)) schedule();

      const ghost = {left:point.x - grab.x, top:point.y - grab.y, width:origin.width, height:origin.height};
      const group = viewing === source!.id ? stored.group_id ?? "" : "";
      const grid = [...panel.querySelectorAll<HTMLElement>(".dw-grid")].find(el => el.dataset.moveGroup === group);
      landing = undefined;
      if (inside && !rail && grid && !collection && (latched || !hit?.closest(".dw-page-rail,.dw-finish,.dw-context,.dw-scroll-controls,.dw-avoidance"))) {
        const rect = grid.getBoundingClientRect(), css = getComputedStyle(grid);
        const gap = parseFloat(css.columnGap), gapY = parseFloat(css.rowGap);
        const col = (grid.clientWidth + gap) / state.columns, row = parseFloat(css.gridAutoRows) + gapY;
        const w = Math.min(stored.w, state.columns);
        const x = Math.max(0, Math.min(state.columns - w, Math.round((ghost.left - rect.left) / col)));
        const visibleBottom = endOfVisibleRows(panel, rect.top, row, gapY);
        const last = Math.min(MAX_ROWS, visibleBottom);
        const y = Math.max(0, Math.min(last - stored.h, Math.round((ghost.top - rect.top) / row)));
        const local = viewing === source!.id;
        const proposed = { ...stored, x, y, w: local ? display.w : w };
        const placed = local && !sourceGrid ? proposed : planPageTransfer(state.page, stored, state.columns, {x,y});
        const candidate = placed ?? proposed;
        const box = {left:rect.left + col * candidate.x, top:rect.top + row * candidate.y,
          width:Math.min(candidate.w, state.columns) * col - gap, height:candidate.h * row - gapY};
        if (!isShortcut(candidate.kind) && !sourceGrid && placed) {
          // The grid still reserves space for the widget. Its visual position
          // follows the pointer between cells, including same-cell movements.
          const dx = Math.round(Math.max(rect.left-box.left, -col/2, Math.min(col/2, rect.right-box.left-box.width, ghost.left-box.left)));
          const dy = Math.round(Math.max(rect.top-box.top, -row/2, Math.min(row/2, panel.getBoundingClientRect().bottom-box.top-box.height, ghost.top-box.top)));
          candidate.display = { ...candidate.display, offset_x:dx, offset_y:dy };
          box.left += dx;
          box.top += dy;
        }
        if(!projected || projected.page!==state.page || projected.columns!==state.columns) {
          projected={page:state.page,columns:state.columns,cards:projectCards(state.page.cards.filter(
            item=>(item.group_id??"")===group),state.columns)};
        }
        const occupied = local && placementError({ ...state.page, cards:projected.cards }, candidate, candidate, state.columns);
        const swap = occupied && !state.editing && !sourceGrid
          ? swapShortcutCells(state.page, stored, candidate, state.columns,projected.cards) : undefined;
        const issue = !placed ? "这一页没有足够的空位" : occupied && !swap ? occupied :
          hitsDesktopIcon(box, state.avoidance) ? "该位置已有 Windows 桌面图标" : "";
        landing = { card:candidate, box, issue, swap };
      }
      const key=[viewing,landing?.box.left,landing?.box.top,landing?.issue,next?.direction,collection?.slot].join("|");
      if (key!==previewKey) {
        previewKey=key;
        show({ card: stored, ghost, landing, edge: next });
      }
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (e.pointerType==="mouse" && !(e.buttons & 1)) {finish(true);return;}
      point.x = e.clientX; point.y = e.clientY;
      if (!dragging) {
        if (Math.hypot(point.x - start.x, point.y - start.y) < 5) return;
        dragging = true;
        try { board!.setPointerCapture(pointerId); } catch {finish(true);return;}
        board!.dataset.cardMoving = "true";
        if (sourceGrid) button.dataset.slotDragging = "true";
        else article!.dataset.moveSource = "true";
      }
      layer.current?.move(point.x-grab.x,point.y-grab.y);
      schedule();
    }
    function up(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (!dragging) { finish(false); return; }
      point.x = e.clientX; point.y = e.clientY;
      track(false);
      const state = latest.current, target = landing;
      if (state.page?.id !== viewing) { finish(true); return; }
      if (collection && state.page && stored.resource_id) {
        const {card, element, slot} = collection;
        const issue = collectionIssue;
        if (sourceGrid && (slot === undefined || (viewing === source!.id && card.id === gridId && button.dataset.launchSlot === String(slot)))) {
          finish(true);
          return;
        }
        finish(!!issue);
        if (issue) state.onNotice(issue);
        else if (state.onCollect(state.page.id, card.id, [stored.resource_id],
          {pageId:source!.id, cardId:gridId ?? stored.id, fromGrid:!!gridId},slot)) {
          animateNextDrop(element, point);
          const from = button.closest<HTMLElement>("[data-launch-grid]");
          if (from && from !== element) animateNextDrop(from, point);
        } else if (viewing !== source!.id) state.onSelect(source!.id);
      } else if (railId && railId !== source!.id) {
        finish(false);
        state.onDrop(stored, railId, source!.id, gridId);
      } else if (!railId && target && !target.issue && state.page?.id === viewing) {
        finish(false);
        if (target.swap) state.onMove(target.swap);
        else if (gridId || viewing !== source!.id) state.onDrop(target.card, viewing, source!.id, gridId);
        else if (target.card.x !== display.x || target.card.y !== display.y ||
          (target.card.display?.offset_x ?? 0) !== (display.display?.offset_x ?? 0) ||
          (target.card.display?.offset_y ?? 0) !== (display.display?.offset_y ?? 0)) {
          const updated = commitScreenPlacement(state.page, target.card, state.columns, true);
          if (updated) state.onMove(updated);
          else state.onNotice("这个位置无法保存，请试试附近的空位。");
        }
      } else {
        finish(true);
        if (target?.issue) state.onNotice(target.issue);
      }
    }
    stop.current = finish;
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", up, options);
    board.addEventListener("lostpointercapture", e => { if(e.target === board && e.pointerId === pointerId) finish(true); }, options);
    button.addEventListener("lostpointercapture", e => { if (!dragging && e.pointerId === pointerId) finish(false); }, options);
    window.addEventListener("pointercancel", e => { if(e.pointerId === pointerId) finish(true); }, options);
    window.addEventListener("blur", e => { if (e.target === window) finish(true); }, options);
    document.addEventListener("visibilitychange", () => { if(document.hidden) finish(true); }, options);
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(true); }
    }, options);
  }
  return { begin, overlay: <MoveLayer ref={layer} snapshot={props.snapshot}/> };
}

type MoveLayerHandle = { show: (preview?: Preview) => void; move: (x:number, y:number) => void };

// Updating the landing outline must not reconcile every card on the page.
// The pointer owns the transform, including moves between a render and its commit.
const MoveLayer = forwardRef<MoveLayerHandle, {snapshot: Snapshot}>(function MoveLayer(props, ref) {
  const [preview, show] = useState<Preview>();
  const ghostNode = useRef<HTMLDivElement>(null);
  const position = useRef({x:0,y:0});
  function paint() {
    const node = ghostNode.current;
    if (!node) return;
    const {x,y} = position.current;
    node.style.transform = ghostTransform(x,y);
    const tile = Math.floor(x/64) + ":" + Math.floor(y/64);
    if (node.dataset.dragTile !== tile) node.dataset.dragTile = tile;
  }
  useImperativeHandle(ref, () => ({
    show,
    move(x,y) {
      position.current = {x,y};
      paint();
    },
  }), []);
  useLayoutEffect(paint, [!!preview]);
  const edge = preview?.edge;
  return preview ? <>
    {preview.landing && <div className="dw-move-cell" style={preview.landing.box} data-desktop-region="" aria-hidden="true" data-invalid={!!preview.landing.issue}/>}
    <div className="dw-move-ghost" ref={ghostNode} style={{width:preview.ghost.width,height:preview.ghost.height}} data-icon={isShortcut(preview.card.kind)} aria-hidden="true">
      {isShortcut(preview.card.kind) && <ShortcutArtwork card={preview.card} snapshot={props.snapshot}/>}
      {!isShortcut(preview.card.kind) && <span>{describeCard(preview.card, props.snapshot).title}</span>}
    </div>
    {edge && <WorkbenchPageEdge key={edge.page.id} direction={edge.direction} name={edge.page.name} x={edge.x} armed />}
  </> : null;
});
