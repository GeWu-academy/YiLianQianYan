import { useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Button, Input, Modal } from "../../components/ui";
import { Plus } from "lucide-react";
import type { Card, DesktopPage, Snapshot } from "./desktopWorkbenchApi";
import { IconTheme, iconLook } from "./iconStyle";
import ShortcutArtwork from "./ShortcutArtwork";
import ShortcutOptions from "./ShortcutOptions";
import { gridSlots, moveGridIcon } from "./workbenchGridDrop";
import { useGridIconMove, type BeginMove } from "./useGridIconMove";

function adjacentSlot(index: number, width: number, direction: string) {
  switch (direction) {
    case "ArrowLeft": return index % width > 0 ? index - 1 : -1;
    case "ArrowRight": return index % width < width - 1 ? index + 1 : -1;
    case "ArrowUp": return index - width;
    case "ArrowDown": return index + width;
    default: return -1;
  }
}

export function visibleGridSlots(slots: ReturnType<typeof gridSlots>, visibleCapacity: number, editing: boolean) {
  if (editing || slots.length <= visibleCapacity) return slots;
  // Project only the occupied rows. Keep the saved gaps and every editable drop target.
  let end = slots.length;
  while (end > visibleCapacity && !slots[end - 1]) end--;
  return slots.slice(0, end);
}

export function LaunchGrid({ card, capacity, page, snapshot, editing, busy, onOpen, onMove, onBeginMove, onAdd, onEdit }: {
  card: Card; capacity: number; snapshot: Snapshot; editing: boolean; busy: boolean; onOpen: (card: Card) => void;
  page: DesktopPage; onBeginMove: BeginMove; onMove: (page: DesktopPage) => void;
  onAdd: () => void; onEdit: (id:string,event:React.MouseEvent)=>void;
}) {
  const theme=useContext(IconTheme);
  const entries = snapshot.catalog.shortcuts;
  const grid = useRef<HTMLDivElement>(null);
  const slots = useMemo(() => gridSlots(card, capacity), [card, capacity]);
  const previous = useRef(slots);
  const beginMove = useGridIconMove(card.id, onBeginMove);
  function dragAt(event: PointerEvent<HTMLButtonElement>, id: string) {
    // Even in a full grid the spaces beside an icon belong to the group.
    const overIcon = Array.from(event.currentTarget.querySelectorAll(".dw-slot-art,.dw-slot-label")).some(node => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom;
    });
    if (overIcon) beginMove(event, id);
    else onBeginMove(event, page.cards.find(item => item.id === card.id) ?? card, card);
  }
  useLayoutEffect(() => {
    const element = grid.current;
    const prior = previous.current;
    previous.current = slots;
    const arrival = element?.dataset.gridArrival;
    if (!element) return;
    delete element.dataset.gridArrival;
    if (slots.every((id, index) => !id || prior[index] === id)) return;
    if (element.closest('[data-motion="false"],[data-pressure="true"]') || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const point = arrival ? JSON.parse(arrival) as { x: number; y: number } : undefined;
    const cells = Array.from(element.querySelectorAll<HTMLElement>("[data-launch-slot]"));
    const bounds = element.getBoundingClientRect();
    const origins = new Map(prior.map((id, index) => [id, index]));
    cells.forEach((cell, index) => {
      const id = slots[index];
      if (!id || id === prior[index]) return;
      const origin = cells[origins.get(id) ?? -1]?.getBoundingClientRect();
      const rect = cell.getBoundingClientRect();
      const from = origin ? {x:origin.left+origin.width/2, y:origin.top+origin.height/2} : point;
      if (!from) return;
      // A drop on the rim must not temporarily extend the panel's scrollable bounds.
      const dx = Math.max(bounds.left - rect.left, Math.min(bounds.right - rect.right, from.x - rect.left - rect.width/2));
      const dy = Math.max(bounds.top - rect.top, Math.min(bounds.bottom - rect.bottom, from.y - rect.top - rect.height/2));
      const body = cell.querySelector<HTMLElement>(".dw-slot-body");
      if (!body) return;
      body.getAnimations().forEach(animation => animation.cancel());
      body.animate([
        { transform: `translate(${dx}px,${dy}px) scale(.87)`, opacity: .6 },
        { transform: "translate(0,0) scale(1)", opacity: 1 },
      ], {duration:230, easing:"cubic-bezier(.18,.8,.26,1)"});
    });
  }, [slots]);
  function moveWithKeyboard(event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) {
    const next = adjacentSlot(index, card.w, event.key);
    if (next < 0 || next >= capacity) return;
    const layout = moveGridIcon(page, card.id, id, card.id, next);
    if (!layout) return;
    event.preventDefault();
    onMove(layout);
    requestAnimationFrame(() => {
      const slot = grid.current?.querySelector<HTMLButtonElement>(`[data-launch-slot="${next}"]`);
      slot?.focus();
      // React preserves focus when reordering keyed buttons. Reveal the new row explicitly.
      if (grid.current?.dataset.extraRows) slot?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }
  // Narrow screens project a grid without altering its saved capacity.
  const remaining = capacity - (card.shortcuts?.length ?? 0);
  const firstFree = slots.indexOf(undefined);
  const shown = visibleGridSlots(slots, card.w * card.h, editing);
  const rows = Math.max(card.h, Math.ceil(shown.length / card.w));
  return <div ref={grid} className="dw-slot-grid" aria-label="格子内容" data-launch-grid={card.id}
    data-extra-rows={rows > card.h || undefined}
    data-grid-can-drop={!busy && remaining > 0 ? "" : undefined}
    style={{"--slot-cols":card.w, "--slot-rows":rows, "--slot-visible-rows":card.h} as CSSProperties}>
    {shown.map((id,index) => {
      if (!id && index === firstFree && editing) {
        return <span key={"empty-"+index} className="dw-slot dw-slot-empty" data-launch-slot={index}>
          <button type="button" className="dw-slot-add" aria-label="向格子添加应用" title="添加应用" onClick={onAdd} disabled={busy}>
            <Plus size={19} strokeWidth={1.6} aria-hidden="true"/>
          </button>
        </span>;
      }
      if (!id) return <span key={"empty-"+index} className="dw-slot dw-slot-empty" data-launch-slot={index} aria-hidden="true"/>;
      const entry = entries?.find(item => item.id === id);
      const shortcut: Card = {...card, kind:"application", resource_id:id, cover_id:null};
      const {title,visible,tile}=iconLook(theme,card,entry?.title ?? (entries ? "原快捷方式不可用" : "快捷方式"),id);
      return <button key={id} type="button" className="dw-slot" data-launch-slot={index} data-slot-id={id}
        data-icon-tile={tile} data-icon-caption={visible}
        disabled={busy} data-icon-name={title} aria-label={(editing ? "编辑" : !entry ? "移动" : "打开")+title}
        onPointerDown={event => dragAt(event,id)}
        onKeyDown={editing ? event=>moveWithKeyboard(event,id,index) : undefined}
        onClick={editing ? event=>onEdit(id,event) : entry ? ()=>onOpen(shortcut) : undefined}>
        <span className="dw-slot-body">
          <span className="dw-slot-art"><ShortcutArtwork card={shortcut} snapshot={snapshot}/></span>
          <span className="dw-slot-label">{title}</span>
        </span>
      </button>;
    })}
  </div>;
}

export function GridContents({ card, snapshot, error, onReload, onClose, onSave }: {
  card: Card; snapshot: Snapshot; error: string; onReload: () => void; onClose: () => void; onSave: (ids:string[])=>void;
}) {
  const [selected, setSelected] = useState(card.shortcuts ?? []);
  const [query, setQuery] = useState("");
  const capacity = card.w * card.h;
  const entries = snapshot.catalog.shortcuts;
  const options = [...(entries ?? [])];
  for (const id of selected) if (!options.some(item=>item.id===id)) options.push({id,title:"原快捷方式不可用",status:"已选择"});
  const filtered = options.filter(item=>item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <Modal open layout="editor" title="格子内容" onClose={onClose} footer={<>
    <span className="mr-auto">{selected.length} / {capacity}</span><Button variant="secondary" onClick={onClose}>取消</Button>
    <Button onClick={()=>onSave(selected)}>确定</Button>
  </>}>
    <div className="dw-fields">
      <Input label="搜索快捷方式" value={query} onChange={event=>setQuery(event.target.value)}/>
      {error && <p role="alert">{error} <button type="button" onClick={onReload}>重试</button></p>}
      {!entries && !error && <p role="status">正在读取快捷方式…</p>}
      <ShortcutOptions scope={snapshot.scope} entries={filtered} selected={selected} capacity={capacity} onChange={setSelected}/>
      {entries && !filtered.length && <p>没有匹配的快捷方式。</p>}
    </div>
  </Modal>;
}
