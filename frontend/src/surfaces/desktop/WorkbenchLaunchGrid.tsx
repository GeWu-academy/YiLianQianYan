import { useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Button, Input, Modal } from "../../components/ui";
import { ChevronRight, Folder, Maximize2, Plus } from "lucide-react";
import ApplicationContainer from "./ApplicationContainer";
import "./containerWidgets.css";
import { containerApps, containerKey, readContainer, visibleAppCount, type ContainerPreferences } from "./containerView";
import type { Card, DesktopPage, Snapshot } from "./desktopWorkbenchApi";
import { IconTheme } from "./iconStyle";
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
  const key = containerKey(snapshot.scope,card.id);
  const [prefs,setPrefs]=useState(()=>readContainer(localStorage.getItem(key),card.id));
  const [expanded,setExpanded]=useState(false);
  const opener=useRef<HTMLButtonElement>(null);
  const [listCount,setListCount]=useState(0);
  const mode=editing?"grid":prefs.view;
  const dedicated=card.id.startsWith("collection-");
  const apps=useMemo(()=>containerApps(slots,entries,card,theme),[slots,entries,card,theme]);
  const byId=useMemo(()=>new Map(apps.map(app=>[app.id,app])),[apps]);
  useLayoutEffect(()=>{
    if(editing)setExpanded(false);
    const el=grid.current;
    if(mode!=="list"||!el)return;
    const measure=()=>setListCount(visibleAppCount(el.clientWidth,el.clientHeight,Math.max(1,apps.length)));
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[mode,apps.length,editing]);
  function saveView(next:ContainerPreferences){
    localStorage.setItem(key,JSON.stringify(next));
    setPrefs(next);
  }
  function moveContainer(event:PointerEvent<HTMLButtonElement>){
    onBeginMove(event,page.cards.find(item=>item.id===card.id)??card,card);
  }
  function allowClick(event:React.MouseEvent<HTMLButtonElement>){
    return !event.detail || !event.currentTarget.closest(".dw-workbench[data-suppress-launch]");
  }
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
    if (mode!=="grid" || slots.every((id, index) => !id || prior[index] === id)) return;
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
  }, [slots,mode]);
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
  const occupiedRows=Math.ceil(((apps[apps.length-1]?.index??0)+1)/card.w);
  const compactRows=dedicated&&!editing&&mode==="grid"&&card.h>=3&&occupiedRows<=2;
  const shown = visibleGridSlots(slots, card.w * card.h, editing);
  const rows = Math.max(card.h, Math.ceil(shown.length / card.w));
  const list=mode==="list";
  const mini=mode==="icon" || (list && listCount===0);
  const vacant=!editing&&!apps.length;
  const label=dedicated||list;
  const vacancy=firstFree<0?undefined:firstFree;
  const modeButton=<button type="button" ref={opener} className="dw-container-open"
    data-card-settings={expanded?"":undefined} data-launch-slot={mini||list?vacancy:undefined}
    aria-haspopup="dialog" aria-expanded={expanded} aria-label="展开应用容器"
    title={prefs.name+" · "+apps.length+" 个应用"} disabled={busy}
    onPointerDown={moveContainer} onClick={event=>{if(allowClick(event))setExpanded(true);}}>
    {mini?<span className="dw-container-stack" aria-hidden="true">
      {apps.length ? apps.slice(0,4).map(app=><ShortcutArtwork key={app.id} card={app.shortcut} snapshot={snapshot}/>):<Folder/>}
      {apps.length>4&&<small>{apps.length}</small>}
    </span>:<>
      <Folder size={15} className="dw-container-folder"/><strong>{prefs.name}</strong><small>{apps.length}</small>
      <Maximize2 size={14} aria-hidden="true"/>
    </>}
  </button>;

  return <>
    {mini?<div ref={grid} className="dw-container-icon" data-container-view={mode} data-launch-grid={card.id}
      data-grid-can-drop={!busy&&remaining>0?"":undefined}>
      {modeButton}
    </div>:<div ref={grid} className={list?"dw-container-list":"dw-slot-grid"} aria-label="格子内容"
      data-launch-grid={card.id} data-container-view={mode} data-named={label&&!editing||undefined} data-short-list={compactRows||undefined}
      data-launch-slot={list?vacancy:undefined}
      data-extra-rows={rows > card.h || undefined}
      data-grid-can-drop={!busy && remaining > 0 ? "" : undefined}
      style={{"--slot-cols":card.w, "--slot-rows":rows, "--slot-visible-rows":compactRows?2:card.h} as CSSProperties}>
      {!editing && modeButton}
      {list ? <>
        {apps.slice(0,listCount).map(app=>
          <button key={app.id} type="button" className="dw-container-row" data-slot-id={app.id}
            data-icon-name={app.title} data-launch-slot={app.index} disabled={busy}
            aria-label={(app.entry?"打开":"移动")+app.title} onPointerDown={event=>beginMove(event,app.id)}
            onClick={app.entry?()=>onOpen(app.shortcut):undefined}>
            <ShortcutArtwork card={app.shortcut} snapshot={snapshot}/><span>{app.title}</span>
          </button>)}
        {apps.length>listCount&&<button className="dw-container-more" type="button" disabled={busy}
          onClick={()=>setExpanded(true)}>查看全部 {apps.length}<ChevronRight size={13}/></button>}
      </>:shown.map((id,index) => {
        if (!id && index === firstFree && (editing || dedicated&&apps.length>0&&index<2*card.w)) {
          return <span key={"empty-"+index} className="dw-slot dw-slot-empty" data-launch-slot={index}>
            <button type="button" className="dw-slot-add" aria-label="向格子添加应用" title="添加应用" onClick={onAdd} disabled={busy}>
              <Plus size={19} strokeWidth={1.6} aria-hidden="true"/>
            </button>
          </span>;
        }
        if (!id) return <span key={"empty-"+index} className="dw-slot dw-slot-empty" data-launch-slot={index} aria-hidden="true"/>;
        const {entry,title,visible,tile,shortcut}=byId.get(id)!;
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
      {vacant && <button type="button" className="dw-container-add" disabled={busy} aria-label="向容器添加应用"
        onPointerDown={moveContainer} onClick={event=>{if(allowClick(event))onAdd();}}>
        <Plus size={20}/><span>添加应用</span>
      </button>}
    </div>}
    {expanded&&!editing&&<div style={{display:"contents"}} onPointerDown={event=>event.stopPropagation()}>
      <ApplicationContainer apps={apps} snapshot={snapshot} capacity={capacity} busy={busy}
        prefs={prefs} opener={opener} onChange={saveView} onClose={()=>setExpanded(false)}
        onManage={()=>{setExpanded(false);onAdd();}}
        onLaunch={app=>{setExpanded(false);onOpen(app.shortcut);}}/>
    </div>}
  </>;
}

export function GridContents({ card, snapshot, error, onReload, onClose, onSave }: {
  card: Card; snapshot: Snapshot; error: string; onReload: () => void; onClose: () => void; onSave: (ids:string[])=>void;
}) {
  const [selected, setSelected] = useState(card.shortcuts ?? []);
  const [selectedOnly, showSelected] = useState(false);
  const [query, setQuery] = useState("");
  const capacity = card.w * card.h;
  const entries = snapshot.catalog.shortcuts;
  const options = [...(entries ?? [])];
  for (const id of selected) if (!options.some(item=>item.id===id)) options.push({id,title:"原快捷方式不可用",status:"已选择"});
  const filtered = options.filter(item=>(!selectedOnly||selected.includes(item.id))&&item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <Modal open layout="editor" title="格子内容" onClose={onClose} footer={<>
    <span className="mr-auto">{selected.length} / {capacity}</span><Button variant="secondary" onClick={onClose}>取消</Button>
    <Button onClick={()=>onSave(selected)}>确定</Button>
  </>}>
    <div className="dw-fields">
      <div className="dw-container-pick">
        <Input label="搜索快捷方式" value={query} onChange={event=>setQuery(event.target.value)}/>
        <button type="button" aria-pressed={selectedOnly} onClick={()=>showSelected(!selectedOnly)}>仅看已选</button>
      </div>
      {selected.length>=capacity && <p className="dw-app-hint" role="status">容器已满。取消选中的应用即可腾出位置，或在编辑模式放大格子。</p>}
      {error && <p role="alert">{error} <button type="button" onClick={onReload}>重试</button></p>}
      {!entries && !error && <p role="status">正在读取快捷方式…</p>}
      <ShortcutOptions scope={snapshot.scope} entries={filtered} selected={selected} capacity={capacity} onChange={setSelected}/>
      {entries && !error && !filtered.length && <p role="status">{selectedOnly && !selected.length?"尚未选择应用。":query?"没有匹配的快捷方式。":"未找到可用的快捷方式。"}</p>}
    </div>
  </Modal>;
}
