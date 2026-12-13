import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus, Settings2, Trash2, X } from "lucide-react";
import type { Card, CardDisplay, DesktopPage } from "./desktopWorkbenchApi";
import type { Point } from "./WorkbenchMenu";
import { commitScreenPlacement, MAX_CARD_WIDTH, MAX_ROWS, projectCards, widgets } from "./workbenchGrid";

const options = [
  ["compact", "精简显示", false], ["no_glow", "显示光效", true],
  ["no_background", "显示背景", true], ["no_border", "显示边框", true],
] as const;
const materials = [
  { label: "玻璃", no_background: false, no_glow: false, no_border: false },
  { label: "雾面", no_background: false, no_glow: true, no_border: true },
  { label: "悬浮", no_background: true, no_glow: true, no_border: true },
];

function Dimension({ label, value, max, update }: {label:string; value:number; max:number; update:(n:number)=>void}) {
  const [entry,setEntry] = useState(String(value));
  useEffect(()=>setEntry(String(value)),[value]);
  const apply = () => {
    const n = Number(entry);
    setEntry(String(value));
    if (entry.trim() && Number.isInteger(n) && n >= 1 && n <= max && n !== value) update(n);
  };
  return <label className="dw-quick-dimension">
    <span>{label}</span>
    <span className="dw-stepper">
      <button type="button" aria-label={"减小"+label} disabled={value<=1} onClick={()=>update(value-1)}><Minus size={12}/></button>
      <input type="number" min={1} max={max} aria-label={label} value={entry}
        onChange={event=>{
          const input = event.target.value;
          setEntry(input);
          const n = Number(input);
          if(input && Number.isInteger(n) && n>=1 && n<=max && n!==value) update(n);
        }} onBlur={apply}
        onKeyDown={event=>{if(event.key==="Enter")event.currentTarget.blur();}}/>
      <button type="button" aria-label={"增加"+label} disabled={value>=max} onClick={()=>update(value+1)}><Plus size={12}/></button>
    </span>
  </label>;
}

function useCardPopup(point: Point, onClose: () => void) {
  const popup = useRef<HTMLDivElement>(null);
  const callbacks = useRef(onClose);
  callbacks.current = onClose;
  useLayoutEffect(() => {
    const el = popup.current!;
    const place = () => {
      const clamp = (pos:number, size:number, extent:number) => Math.max(6,Math.min(pos+size+6<=extent ? pos : pos-size, extent-size-6));
      el.style.left = clamp(point.x,el.offsetWidth,innerWidth)+"px";
      el.style.top = clamp(point.y,el.offsetHeight,innerHeight)+"px";
    };
    place();
    const previous = document.activeElement;
    (el.querySelector<HTMLElement>('[role="menuitem"]') ?? el).focus({preventScroll:true});
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize",place);
    return ()=>{
      observer.disconnect();
      window.removeEventListener("resize",place);
      if (previous instanceof HTMLElement && previous.isConnected && el.contains(document.activeElement)) previous.focus({preventScroll:true});
    };
  },[point.x,point.y]);
  useEffect(() => {
    const outside = (e:PointerEvent) => {if(e.button!==2 && !popup.current?.contains(e.target as Node)) callbacks.current();};
    const key = (e:KeyboardEvent) => {
      if(e.key==="Escape"){e.preventDefault(); e.stopImmediatePropagation(); callbacks.current();}
    };
    const blur = () => callbacks.current();
    document.addEventListener("pointerdown",outside);
    window.addEventListener("keydown",key,true);
    window.addEventListener("blur",blur);
    return ()=>{document.removeEventListener("pointerdown",outside);window.removeEventListener("keydown",key,true);window.removeEventListener("blur",blur);};
  },[]);
  return popup;
}

export function WorkbenchIconMenu({point, onClose, onEdit, onRemove}: {
  point: Point; onClose: () => void; onEdit: () => void; onRemove: () => void;
}) {
  const popup = useCardPopup(point, onClose);
  return <div ref={popup} role="menu" aria-label="图标操作" className="dw-context dw-icon-menu"
    data-desktop-region="" data-icon-menu="" onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        items[step ? (index + step + items.length) % items.length : event.key === "Home" ? 0 : items.length - 1]?.focus();
      } else if (event.key === "Tab") onClose();
    }}>
    <button type="button" role="menuitem" className="dw-menu-item" onClick={onEdit}><Settings2 size={15}/>编辑图标</button>
    <button type="button" role="menuitem" className="dw-menu-item" onClick={onRemove} aria-describedby="dw-icon-delete-note">
      <Trash2 size={15}/>删除图标
    </button>
    <small id="dw-icon-delete-note">仅从布局移除，保留原文件</small>
  </div>;
}

export default function WorkbenchCardSettings({ card, page, columns, point, onUpdate, onRemove, onContents, onClose }: {
  card: Card; page: DesktopPage; columns: number; point: Point; onUpdate:(next:DesktopPage)=>void;
  onRemove:()=>void; onContents:()=>void; onClose:()=>void;
}) {
  const popup = useCardPopup(point, onClose);
  const [issue, setIssue] = useState("");

  const shown = projectCards(page.cards.filter(c=>(c.group_id ?? null)===(card.group_id ?? null)), columns).find(c=>c.id===card.id) ?? card;
  function resize(axis:"w"|"h", size:number) {
    const next = {...shown,[axis]:size};
    const savedWidth = axis === "h" ? card.w : next.w;
    if ((card.shortcuts?.length ?? 0) > savedWidth*next.h) {setIssue("格子里还有快捷方式，请先减少内容。");return;}
    next.x = Math.min(next.x, columns-next.w);
    next.y = Math.min(next.y, MAX_ROWS-next.h);
    const changed = commitScreenPlacement(page, next, columns, axis === "h" && card.w !== shown.w);
    if (!changed) {setIssue("旁边已有组件，先移到空位再扩大。");return;}
    setIssue("");
    onUpdate(changed);
  }
  function setDisplay(change: CardDisplay) {
    const display = {...card.display, ...change};
    onUpdate({...page,cards:page.cards.map(c=>c.id===card.id ? {...card,display} : c)});
  }
  return <div ref={popup} className="dw-context dw-card-settings" role="dialog" aria-label="组件设置" tabIndex={-1}
    data-desktop-region="" data-card-settings="" onContextMenu={e=>e.preventDefault()}>
    <header><strong>{widgets[card.kind].name}</strong><button type="button" aria-label="关闭组件设置" onClick={onClose}><X size={14}/></button></header>
    <Dimension label="宽度" value={shown.w} max={Math.min(MAX_CARD_WIDTH,columns)} update={n=>resize("w",n)}/>
    <Dimension label="高度" value={shown.h} max={MAX_ROWS} update={n=>resize("h",n)}/>
    {!!(card.display?.offset_x || card.display?.offset_y) && <button type="button" className="dw-menu-item"
      onClick={()=>setDisplay({offset_x:0,offset_y:0})}>对齐到网格</button>}
    {issue && <p role="alert">{issue}</p>}
    <hr/>
    {card.kind !== "application" && card.kind !== "game" && <div className="dw-materials" role="group" aria-label="组件材质">
      {materials.map(({label,...preset}) => <button key={label} type="button"
        aria-pressed={Object.entries(preset).every(([key,value]) => Boolean(card.display?.[key as keyof CardDisplay]) === value)}
        onClick={() => setDisplay(preset)}>{label}</button>)}
    </div>}
    {options.map(([flag,label,inverse])=><label className="dw-quick-check" key={flag}>
      {flag === "compact" && card.kind === "clock" ? "只显示时间" : label}
      <input type="checkbox" checked={inverse ? !card.display?.[flag] : !!card.display?.[flag]} onChange={()=>setDisplay({[flag]:!card.display?.[flag]})}/>
    </label>)}
    <hr/>
    <button type="button" className="dw-menu-item" onClick={onContents}><Settings2 size={15}/>{card.kind==="clock" ? "大小和分组" : "设置内容"}</button>
    <button type="button" className="dw-menu-item" onClick={onRemove}><Trash2 size={15}/>移除组件</button>
  </div>;
}
