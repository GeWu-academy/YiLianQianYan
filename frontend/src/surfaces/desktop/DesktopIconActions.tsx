import { useId, useLayoutEffect, useState } from "react";
import { AppWindow, Ellipsis, FolderOpen, Info, MousePointer2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Input, Modal, Select } from "../../components/ui";
import type { Card, DesktopPage, Entry, Layout, Snapshot } from "./desktopWorkbenchApi";
import type { Appearance } from "./desktopAppearance";
import { changeIcon, iconLook, materials, type IconStyle } from "./iconStyle";
import { useCardPopup } from "./WorkbenchCardSettings";
import type { Point } from "./WorkbenchMenu";
import { planPageTransfer, transferCard } from "./workbenchDraft";
import { unpackToPage } from "./workbenchGridDrop";
import ShortcutArtwork from "./ShortcutArtwork";
import "./desktopIconActions.css";

type Item = {card:Card; slot?:string; snapshot:Snapshot; style:Appearance; onClose:()=>void};
type Command = "properties" | "location" | "menu";

function describe({card,slot,snapshot}:Item) {
  const id=slot ?? card.resource_id ?? "";
  const entry=snapshot.catalog.shortcuts?.find(item=>item.id===id);
  const artwork:Card=slot ? {id:slot,resource_id:slot,kind:"application",x:0,y:0,w:1,h:1} : card;
  return {id,entry,artwork,original:entry?.title ?? "快捷方式不可用"};
}

export function DesktopIconMenu(props:Item & {
  point:Point; onEdit:()=>void; onOpen:(card:Card)=>void; onRemove:()=>void;
  perform:(op:()=>Promise<void>)=>Promise<void>;
}) {
  const {point,onClose,snapshot,style,slot,card}=props;
  const popup=useCardPopup(point,onClose);
  const {entry,id,artwork,original}=describe(props);
  const title=iconLook(style,card,original,slot).title;
  function native(action:Command){
    onClose();
    void props.perform(()=>invoke<void>("desktop_icon_action",{scope:snapshot.scope,id,action,x:point.x,y:point.y}));
  }
  return <div ref={popup} role="menu" aria-label="图标操作" className="dw-context dw-icon-menu"
    data-desktop-region="" data-icon-menu="" onContextMenu={e=>e.preventDefault()}
    onKeyDown={event=>{
      const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'));
      const index=items.indexOf(document.activeElement as HTMLButtonElement);
      const step=event.key==="ArrowDown"?1:event.key==="ArrowUp"?-1:0;
      if (step || event.key==="Home" || event.key==="End"){
        event.preventDefault();
        items[step ? (index+step+items.length)%items.length : event.key==="Home"?0:items.length-1]?.focus();
      } else if(event.key==="Tab") onClose();
      else if(event.key==="F2"){event.preventDefault();props.onEdit();}
    }}>
    <header className="dw-icon-identity"><ShortcutArtwork card={artwork} snapshot={snapshot}/><strong title={title}>{title}</strong></header>
    <button type="button" role="menuitem" className="dw-menu-item" disabled={!entry}
      onClick={()=>{onClose();props.onOpen(artwork);}}><MousePointer2 size={15}/>打开</button>
    <button type="button" role="menuitem" className="dw-menu-item" disabled={!entry}
      onClick={()=>native("location")}><FolderOpen size={15}/>打开所在位置</button>
    <hr/>
    <button type="button" role="menuitem" className="dw-menu-item" onClick={props.onEdit} aria-label="编辑图标" aria-keyshortcuts="F2">
      <Pencil size={15}/>编辑图标<kbd aria-hidden="true">F2</kbd></button>
    <button type="button" role="menuitem" className="dw-menu-item" onClick={props.onRemove}
      title="只从当前布局移除，保留原文件"><Trash2 size={15}/>从桌面移除</button>
    <hr/>
    <button type="button" role="menuitem" className="dw-menu-item" disabled={!entry} onClick={()=>native("properties")}>
      <Info size={15}/>属性</button>
    <button type="button" role="menuitem" className="dw-menu-item" disabled={!entry} onClick={()=>native("menu")}>
      <Ellipsis size={15}/>显示更多选项</button>
  </div>;
}

function IconPreview({card,look,entry,snapshot,slot}:{
  card:Card; look:ReturnType<typeof iconLook>; entry?:Entry; snapshot:Snapshot; slot?:string;
}) {
  return <div className="dw-icon-sample">
    <div className="dw-icon-stage">
      <div className="dw-icon-example" data-icon-tile={look.tile} data-game={card.kind==="game"}>
        <ShortcutArtwork card={card} snapshot={snapshot}/>
        {look.visible && <span>{look.title}</span>}
      </div>
    </div>
    <div className="dw-icon-origin">
      <small><AppWindow size={14} aria-hidden="true"/>{slot ? "收纳格内" : card.kind==="game" ? "游戏封面" : "桌面图标"}</small>
      <strong>{entry?.title ?? "原快捷方式不可用"}</strong>
      <span>{entry?.status ?? "请检查原文件是否已移动"}</span>
    </div>
  </div>;
}

export function DesktopIconEditor(props:Item & {
  page:DesktopPage; layout:Layout; columns:number; busy:boolean;
  from?:Point;
  onApply:(style:Appearance,layout:Layout,destination:string)=>void;
  onLayout:()=>void;
}) {
  const {page,layout,style,card,slot,snapshot,onClose,columns,busy}=props;
  const {entry,id,artwork,original}=describe(props);
  const form=useId();
  // Open on the first click. A second click at the original icon must not hit
  // a newly mounted backdrop or a button placed over the same coordinates.
  useLayoutEffect(()=>{
    const point=props.from;
    if(!point)return;
    const consume=(event:MouseEvent)=>{
      if(event.detail && Math.hypot(event.clientX-point.x,event.clientY-point.y)<6){
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const detach=()=>window.removeEventListener("click",consume,true);
    window.addEventListener("click",consume,{capture:true,once:true});
    const timer=window.setTimeout(detach,500);
    return ()=>{detach();window.clearTimeout(timer);};
  },[props.from]);
  const [patch,setPatch]=useState<IconStyle>(style.icons?.[id] ?? {});
  const [destination,setDestination]=useState(page.id);
  const [problem,setProblem]=useState("");
  const nextStyle=changeIcon(style,id,patch);
  const look=iconLook(nextStyle,card,original,slot);
  const moved=destination!==page.id;
  const changed=JSON.stringify(nextStyle.icons?.[id])!==JSON.stringify(style.icons?.[id]);
  function apply(){
    if(busy) return;
    const target=layout.pages.find(item=>item.id===destination);
    if(!target){setProblem("页面已移除，请重新选择。");return;}
    let next:Layout|null=layout;
    if(moved){
      if(slot) next=unpackToPage(layout,page.id,card.id,slot,destination,columns,card);
      else{
        const placed=planPageTransfer(target,card,columns);
        next=placed ? transferCard(layout,page.id,destination,placed) : null;
      }
    }
    if(!next){setProblem("这一页放不下该图标，请换一页。");return;}
    props.onApply(nextStyle,next,destination);
  }
  return <Modal open layout="editor" title="编辑图标" className="dw-icon-editor" onClose={onClose}
    footer={<>
      <Button size="sm" className="mr-auto" variant="ghost" disabled={busy}
        onClick={()=>{setPatch({});setProblem("");setDestination(page.id);}}><RotateCcw size={14}/>恢复默认</Button>
      <Button variant="secondary" onClick={onClose} disabled={busy}>取消</Button>
      <Button type="submit" form={form} disabled={busy}>{moved?"移动并应用":"应用"}</Button>
    </>}>
    <form id={form} className="dw-icon-form" onSubmit={e=>{e.preventDefault();apply();}}>
      <IconPreview card={artwork} snapshot={snapshot} look={look} entry={entry} slot={slot}/>
      <div className="dw-icon-fields">
        <Input label="显示名称" placeholder={original} value={patch.alias ?? ""} maxLength={64}
          onChange={e=>setPatch({...patch,alias:e.target.value})}/>
        <fieldset><legend>图标底板</legend><div className="dw-icon-materials">
          {materials.map(m=><button type="button" key={m.id} aria-pressed={(patch.material ?? "auto")===m.id}
            onClick={()=>setPatch({...patch,material:m.id})}><i data-material={m.id}/>{m.label}</button>)}
        </div></fieldset>
        <div className="dw-icon-selects">
          <Select label="名称显示" value={patch.caption??""} options={[{value:"",label:"跟随桌面"},{value:"show",label:"显示"},{value:"hide",label:"隐藏"}]}
            onChange={e=>setPatch({...patch,caption:e.target.value==="show" ? "show" : e.target.value==="hide" ? "hide" : undefined})}/>
          <Select label="所在页面" value={destination} options={layout.pages.map(p=>({value:p.id,label:p.name}))}
            onChange={e=>{setDestination(e.target.value);setProblem("");}}/>
        </div>
        <p>{slot && moved ? "移动后将从收纳格取出，放到目标页。" : "名称和底板跟随这个图标，原文件保持不变。"}
          应用后点「完成」保存桌面。</p>
        {!changed && !moved && <button type="button" className="dw-icon-advanced" onClick={props.onLayout}>
          {slot ? "管理收纳格内容" : card.kind==="game" ? "尺寸、分组与封面" : "尺寸、分组与快捷方式"}</button>}
        {problem && <p role="alert">{problem}</p>}
      </div>
    </form>
  </Modal>;
}
