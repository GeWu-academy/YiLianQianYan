import {WidgetLight} from "./MotionWall";
import {inShelf} from "./gameShelfLayout";
import {MediaWidget} from "./MediaDesk";
import {compactScene} from "./sceneLayout";
import {SceneClock,SceneDock} from "./SceneWidgets";
import {calendarSize,monthOnly,sameWidget,widgetLabel} from "./deskWidgets";
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import {GlassLens} from "./LiquidGlass";
import MinuteClock from "./MinuteClock";
import WorkbenchAgenda from "./WorkbenchAgenda";
import { AudioLines,Images,ListChecks, AppWindow, Bell, Check, Clock3, FolderOpen, Gamepad2, MessageSquare, SlidersHorizontal } from "lucide-react";
import { IconTheme, iconLook } from "./iconStyle";
import ShortcutArtwork from "./ShortcutArtwork";
import { LaunchGrid } from "./WorkbenchLaunchGrid";
import type { BeginMove } from "./useGridIconMove";
import type { Card, DesktopPage, Snapshot } from "./desktopWorkbenchApi";
import { commitScreenPlacement, describeCard, idleDefaultInbox, isShortcut, isMediaCard, maxCardWidth, mediaSizeIssue, MAX_ROWS, placementError, projectCards, widgets } from "./workbenchGrid";

const icons = { game_shelf:Gamepad2,photo_wall:Images,music_visualizer:AudioLines,agenda: ListChecks, workspace: FolderOpen, conversation: MessageSquare, approval: Bell, clock: Clock3, application: AppWindow, game: Gamepad2, folder: FolderOpen, grid: AppWindow };
const cellStyle = (card: Card, columns: number): CSSProperties => ({
  gridColumn: `${card.x + 1} / span ${card.w}`,
  gridRow: `${card.y + 1} / span ${card.h}`,
  left: card.x === 0 ? Math.max(0,card.display?.offset_x ?? 0) :
    card.x + card.w >= columns ? Math.min(0,card.display?.offset_x ?? 0) : card.display?.offset_x,
  top: card.y === 0 ? Math.max(0,card.display?.offset_y ?? 0) : card.display?.offset_y,
});



type DragMode = "move" | "resize";
type Drag = { candidate: Card };

interface DragPointer {
  id: number;
  handle: HTMLButtonElement;
  stored: Card;
  display: Card;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  gridTop: number;
  columnStep: number;
  rowStep: number;
  scrollPane: HTMLElement | null;
  frame: number;
  candidate: Card | null;
}
interface Props {
  page: DesktopPage;
  groupId: string | null;
  snapshot: Snapshot;
  columns: number;
  editing: boolean;
  visible: boolean;
  motion: boolean;
  busy: boolean;
  avoidance?: IconOccupancy;
  onMove: (page: DesktopPage) => void;
  onBeginMove: BeginMove;
  onConfigure: (card: Card, slot?: string, click?: React.MouseEvent) => void;
  onOpen: (card: Card) => void;
  onNotice: (notice: string) => void;
}
export type IconOccupancy = {
  areas:{x:number;y:number;width:number;height:number}[];
  origin:{x:number;y:number};
  scale:number;
};

export default function WorkbenchGridView({
  page,
  groupId,
  snapshot,
  columns,
  editing,
  visible,
  motion,
  busy,
  avoidance,
  onMove,
  onBeginMove,
  onConfigure,
  onOpen,
  onNotice,
}: Props) {
  const theme = useContext(IconTheme);
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const pointer = useRef<DragPointer | null>(null);

  const endDrag = useCallback(() => {
    const active = pointer.current;
    pointer.current = null;
    setDrag(null);
    if (!active) return;
    cancelAnimationFrame(active.frame);
    if (active.handle.hasPointerCapture(active.id)) active.handle.releasePointerCapture(active.id);
  }, []);
  useLayoutEffect(endDrag, [columns, endDrag]);
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      endDrag();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [dragging, endDrag]);
  useEffect(() => () => {
    cancelAnimationFrame(pointer.current?.frame ?? 0);
  }, []);

  const groupCards = useMemo(() => page.cards.filter(card => (card.group_id ?? null) === groupId), [page.cards, groupId]);
  const cards = useMemo(() => (!editing ? compactScene(page,groupCards,columns) : undefined) ?? projectCards(groupCards, columns), [page,groupCards,columns,editing]);

  function preview(active: DragPointer) {
    const element = grid.current;
    if (!element) return null;
    const { display, stored, columnStep, rowStep } = active;
    const dx = active.clientX - active.startX;
    const dy = active.clientY - active.startY;
    if (!active.candidate && dx * dx + dy * dy < 16) return null;
    const offsetY = dy + active.gridTop - element.getBoundingClientRect().top;
    const columnsMoved = Math.round(dx / columnStep);
    const rowsMoved = Math.round(offsetY / rowStep);
    const next = { ...stored, x: display.x, y: display.y, w: display.w };
    next.w = Math.max(1, Math.min(display.w + columnsMoved, columns - display.x, maxCardWidth(stored.kind)));
    next.h = Math.max(1, Math.min(display.h + rowsMoved, MAX_ROWS - display.y));
    const previous = active.candidate;
    if (!previous || next.w !== previous.w || next.h !== previous.h) {
      active.candidate = next;
      setDrag({ candidate: next });
    }
    return next;
  }

  function scrollAtEdge(active: DragPointer) {
    if (active.frame || !active.scrollPane || !active.candidate) return;
    let previousTime: number | undefined;
    function tick(time: number) {
      active.frame = 0;
      if (pointer.current !== active) return;
      const pane = active.scrollPane!;
      const bounds = pane.getBoundingClientRect();
      const edge = Math.min(48, bounds.height / 4);
      const fromStart = active.clientY - bounds.top;
      const fromEnd = bounds.bottom - active.clientY;
      if (fromStart >= edge && fromEnd >= edge) return;
      const distance = fromStart < edge ? fromStart - edge : edge - fromEnd;
      const before = pane.scrollTop;
      const elapsed = previousTime === undefined ? 16 : Math.min(time - previousTime, 32);
      previousTime = time;
      const speed = 18;
      pane.scrollTop += Math.max(-speed, Math.min(speed, distance / 3)) * elapsed / 16;
      if (pane.scrollTop === before) return;
      preview(active);
      active.frame = requestAnimationFrame(tick);
    }
    active.frame = requestAnimationFrame(tick);
  }

  function resizeEvents(stored: Card, display: Card) {
    function track(event: PointerEvent<HTMLButtonElement>) {
      const active = pointer.current;
      if (!active || active.id !== event.pointerId) return null;
      active.clientX = event.clientX;
      active.clientY = event.clientY;
      return preview(active);
    }
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        const element = grid.current;
        const article = event.currentTarget.closest("article");
        if (!element || !article || !event.isPrimary || event.button !== 0 || pointer.current) return;
        const css = getComputedStyle(element);
        const columnStep = (element.clientWidth + parseFloat(css.columnGap)) / columns;
        const rowStep = parseFloat(css.gridAutoRows) + parseFloat(css.rowGap);
        if (!(columnStep > 0 && rowStep > 0)) return;
        const handle = event.currentTarget;
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        pointer.current = {
          id: event.pointerId, handle, stored, display,
          startX: event.clientX, startY: event.clientY, clientX: event.clientX, clientY: event.clientY,
          gridTop: element.getBoundingClientRect().top, columnStep, rowStep,
          scrollPane: element.closest<HTMLElement>("[data-desktop-scroll]"),
          frame: 0, candidate: null,
        };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (track(event) && pointer.current) scrollAtEdge(pointer.current);
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current?.id !== event.pointerId) return;
        const next = track(event);
        endDrag();
        if (!next) return;
        if (next.w !== display.w || next.h !== display.h) {
          commit(next, "resize");
        }
      },
      onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current?.handle === event.currentTarget) endDrag();
      },
      onLostPointerCapture(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current?.handle === event.currentTarget) endDrag();
      },
    };
  }

  function commit(card: Card, mode: DragMode) {
    const error = placementIssue(card,card.x,card.y);
    if (error) {
      onNotice(error);
      return;
    }
    const preserveWidth = mode === "move" || cards.find(other => other.id === card.id)?.w === card.w;
    const next = commitScreenPlacement(page,card,columns,preserveWidth);
    if (!next) { onNotice("这个位置无法保存，请试试附近的空位。"); return; }
    onMove(next);
    onNotice(mode === "resize" ? `大小已调整为 ${card.w} × ${card.h} 格` : `已移到第 ${card.y + 1} 行、第 ${card.x + 1} 列`);
  }
  function placementIssue(card:Card,x:number,y:number) {
    const sizeIssue=mediaSizeIssue(card,columns);
    if(sizeIssue)return sizeIssue;
    if(monthOnly(card)&&(card.w<Math.min(columns,3)||card.h<4))return "月历至少需要 3 × 4 格";
    const inGrid=placementError({ ...page, cards },card,{x,y},columns);
    const element=grid.current;
    if(inGrid || !avoidance || !element) return inGrid;
    const bounds=element.getBoundingClientRect();
    const css=getComputedStyle(element);
    const gx=parseFloat(css.columnGap),gy=parseFloat(css.rowGap);
    const strideX=(element.clientWidth+gx)/columns,strideY=parseFloat(css.gridAutoRows)+gy;
    const {origin,scale,areas}=avoidance;
    const left=origin.x+(bounds.left+x*strideX)*scale,top=origin.y+(bounds.top+y*strideY)*scale;
    const right=left+(card.w*strideX-gx)*scale,bottom=top+(card.h*strideY-gy)*scale;
    return areas.some(area=>left<area.x+area.width && right>area.x && top<area.y+area.height && bottom>area.y)
      ? "该位置已有 Windows 桌面图标" : "";
  }
  function keyboardArrange(event: KeyboardEvent<HTMLButtonElement>, card: Card, position: Card, mode: DragMode) {
    const offsets: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = offsets[event.key];
    if (!delta) return;
    event.preventDefault();
    if (mode === "move") {
      commit({ ...card, x: position.x + delta[0], y: position.y + delta[1], w: position.w }, mode);
    } else {
      const w = position.w + delta[0];
      const h = position.h + delta[1];
      if (w < 1 || h < 1 || w > maxCardWidth(card.kind)) return;
      commit({ ...card, x: position.x, y: position.y, w, h }, mode);
    }
  }
  const candidate = drag?.candidate;
  const reason = candidate ? placementIssue(candidate,candidate.x,candidate.y) : "";
  return (
    <div
      ref={grid}
      className="dw-grid"
      data-move-group={groupId ?? ""}
      role="list"
      aria-label={groupId ? "分组卡片" : "桌面卡片"}
      data-editing={editing}
      style={{ "--dw-columns": columns } as CSSProperties}
    >
      {cards.map((card, index) => {
        if(card.id.startsWith("win-")&&!snapshot.desktopIcons)return null;
        if(!editing&&(card.kind==="clock"||card.kind==="agenda")&&page.cards.find(c=>sameWidget(c,card))?.id!==card.id)return null;
        if (!editing && (idleDefaultInbox(card,snapshot)||(page.id.startsWith("studio-arcade-")&&inShelf(card)))) return null;
        const storedCard = groupCards[index];
        const { title: original, status, target } = describeCard(card, snapshot);
        const icon = isShortcut(card.kind) ? iconLook(theme,card,original) : undefined;
        const title=icon?.title ?? (card.kind==="clock"?widgetLabel(card):original);
        const Icon = icons[card.kind];
        const inbox = card.kind === "approval" && !card.resource_id && card.h > 1 && card.w > 1;
        const canOpen = !!target || (card.kind === "approval" && !card.resource_id);
        const calendar=calendarSize(card)&&!editing;
        const media=isMediaCard(card.kind)?card.kind:undefined;
        const dock=card.kind==="grid" && card.id.startsWith("studio-") && !card.shortcuts?.length && !editing;
        const active = candidate?.id === card.id;
        const displayed = active ? { ...card, w: candidate.w, h: candidate.h } : card;
        return (
          <article
            data-short={card.h === 1}
            data-narrow={card.w === 1}
            key={card.id}
            role="listitem"
            className="dw-card"
            data-card={card.id}
            data-icon-name={media || card.kind === "grid" || card.kind === "clock" || card.kind === "agenda" ? undefined : title}
            data-desktop-region=""
            data-kind={card.kind}
            data-calendar={calendar||undefined}
            data-media-widget={media}
            data-dock={dock||undefined}
            data-collection={card.id.startsWith("collection-")||undefined}
            data-icon-tile={icon?.tile}
            data-icon-caption={icon?.visible}
            data-inbox={inbox || undefined}
            data-compact-card={card.display?.compact || undefined}
            data-no-border={card.display?.no_border || undefined}
            data-no-glow={card.display?.no_glow || undefined}
            data-no-background={card.display?.no_background || undefined}
            data-dragging={active}
            data-drop-invalid={active && !!reason}
            onPointerDown={card.kind === "grid" ? event => {
              if (!(event.target as Element).closest("button")) onBeginMove(event, storedCard, card);
            } : undefined}
            style={cellStyle(displayed,columns)}
          >
            {!card.display?.no_background && !card.display?.no_glow && icon?.tile!=="none" && icon?.tile!=="mist" && <GlassLens/>}
            {!editing&&!card.display?.no_background&&!isShortcut(card.kind)&&<WidgetLight/>}
            {(isShortcut(card.kind) || (card.kind === "folder" && card.cover_id)) && <ShortcutArtwork card={card} snapshot={snapshot} />}
            {dock && <SceneDock card={card} snapshot={snapshot} busy={busy} onConfigure={()=>onConfigure(storedCard)} onOpen={onOpen}/>}
            {card.kind === "grid" && !dock && <LaunchGrid card={card} capacity={storedCard.w * storedCard.h} page={page} onBeginMove={onBeginMove}
              snapshot={snapshot} editing={editing} busy={busy} onOpen={onOpen} onMove={onMove} onAdd={()=>onConfigure(storedCard)} onEdit={(id,event)=>onConfigure(storedCard,id,event)}/>}
            {media && <MediaWidget editing={editing} key={snapshot.scope} kind={media} page={page} card={storedCard}
              snapshot={snapshot} busy={busy} onMove={onMove} onOpen={onOpen} visible={visible} motion={motion}/>}
            {!media && !isShortcut(card.kind) && card.kind !== "clock" && card.kind !== "grid" && card.kind !== "agenda" && !inbox && <div className="dw-card-top">
              <span className="dw-card-kind">
                <Icon size={17} aria-hidden="true" />
                {editing && widgets[card.kind].name}
              </span>
            </div>}
            {editing && (
                <button
                  type="button"
                  className="dw-drag-surface"
                  aria-label={icon ? `编辑${title}` : `移动${title}`}
                  aria-description={icon ? "单击编辑，拖动或使用方向键移动" : undefined}
                  onClick={icon ? event=>onConfigure(storedCard,undefined,event) : undefined}
                  disabled={busy}
                  onKeyDown={(event) => keyboardArrange(event, storedCard, card, "move")}
                  onPointerDown={event => onBeginMove(event, storedCard, card)}
                />
            )}
            {calendar ? <SceneClock visible={visible} monthOnly={monthOnly(card)}/> : card.kind === "agenda" && !editing ? <WorkbenchAgenda key={snapshot.scope} snapshot={snapshot} busy={busy} focus={page.id.startsWith("studio-focus-")}/> : inbox ? <div className="dw-inbox">
              <span className="dw-inbox-count" data-empty={!snapshot.catalog.approvals.length}>
                {snapshot.catalog.approvals.length || <Check size={22} strokeWidth={2.3}/>}
              </span>
              <strong className="dw-card-title">{snapshot.catalog.approvals.length ? "项待确认" : "待确认"}</strong>
            </div> : card.kind !== "grid" && !media && <strong className="dw-card-title">
              {card.kind === "clock" ? <MinuteClock visible={visible} /> : title}
            </strong>}
            {editing && !icon && <div className="dw-card-bottom">
              {media&&<span><Icon size={15}/>{title}</span>}
              {!inbox && !isShortcut(card.kind) && card.kind !== "grid" && !target && status && <span>{status}</span>}
                <button
                  type="button"
                  className="dw-icon"
                  aria-label={`设置${title}`}
                  title="卡片设置"
                  disabled={busy}
                  onClick={() => onConfigure(storedCard)}
                >
                  <SlidersHorizontal size={14} />
                </button>
            </div>}
            {editing && !icon && <button type="button" className="dw-resize-corner" disabled={busy}
              aria-label={`调整${title}的大小`} title="拖动调整大小，或用方向键"
              onKeyDown={event => keyboardArrange(event, storedCard, card, "resize")}
              {...resizeEvents(storedCard, card)}/>}
            {!editing && (canOpen || isShortcut(card.kind)) && (
              <button
                type="button"
                disabled={busy}
                className="dw-open-card"
                aria-label={`${canOpen ? "打开" : "移动"}${title}`}
                data-icon-name={title}
                onPointerDown={isShortcut(card.kind) ? event => onBeginMove(event, storedCard, card) : undefined}
                onClick={canOpen ? () => onOpen(storedCard) : undefined}
              />
            )}
          </article>
        );
      })}
    </div>
  );
}
