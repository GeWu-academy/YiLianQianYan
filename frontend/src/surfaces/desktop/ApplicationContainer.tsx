import { type RefObject, useState } from "react";
import { AppWindow, ArrowUpRight, Check, Grid2X2, List, Pencil, Settings2, X } from "lucide-react";
import {Button, Input, Modal} from "../../components/ui";
import type {Snapshot} from "./desktopWorkbenchApi";
import ShortcutArtwork from "./ShortcutArtwork";
import {matchingApps, type AppItem, type AppView, type ContainerPreferences} from "./containerView";

const views = [["grid", "网格", Grid2X2], ["list", "列表", List], ["icon", "图标", AppWindow]] as const;

export default function ApplicationContainer({apps,snapshot,busy,prefs,capacity,opener,onChange,onManage,onLaunch,onClose}:{
  apps:AppItem[]; snapshot:Snapshot; busy:boolean; prefs:ContainerPreferences; capacity:number;
  opener:RefObject<HTMLButtonElement>; onChange:(next:ContainerPreferences)=>void;
  onManage:()=>void; onLaunch:(item:AppItem)=>void; onClose:()=>void;
}){
  const [query,setQuery]=useState("");
  const [name,setName]=useState<string>();
  const [error,setError]=useState("");
  const matches=matchingApps(apps,query);
  const unavailable=apps.some(app=>!app.entry);
  function save(next:ContainerPreferences) {
    try { onChange(next); setError(""); return true; }
    catch { setError("容器外观未保存，请重试。"); return false; }
  }
  function rename(){
    if (name?.trim() && save({...prefs,name:name.trim()}))setName(undefined);
  }
  function choose(view:AppView){save({...prefs,view});}
  return <Modal open layout="compact" title="应用容器" className="dw-app-dialog" returnFocusRef={opener}
    onClose={onClose} footer={<>
      <span className="mr-auto text-sm text-[var(--text-secondary)]">{apps.length} / {capacity} 个应用</span>
      <Button size="sm" disabled={busy} onClick={onManage}><Settings2 size={15}/>管理应用</Button>
    </>}>
    <div className="dw-app-panel">
      {name===undefined ? <div className="dw-app-heading">
        <strong>{prefs.name}</strong>
        <button type="button" title="重命名容器" aria-label="重命名容器" onClick={()=>setName(prefs.name)}><Pencil size={15}/></button>
      </div> : <div className="dw-app-heading">
        <Input aria-label="容器名称" maxLength={28} autoFocus value={name} onChange={event=>setName(event.target.value)}
          onKeyDown={event=>{
            if(event.nativeEvent.isComposing)return;
            if(event.key==="Enter"){event.preventDefault();rename();}
            if(event.key==="Escape"){event.preventDefault();setName(undefined);}
          }}/>
        <button type="button" aria-label="保存名称" disabled={!name.trim()} onClick={rename}><Check size={17}/></button>
        <button type="button" aria-label="取消重命名" onClick={()=>setName(undefined)}><X size={17}/></button>
      </div>}
      <div role="group" aria-label="桌面显示方式" className="dw-app-views">
        {views.map(([view,label,Icon])=><button key={view} type="button" aria-pressed={prefs.view===view} onClick={()=>choose(view)}>
          <Icon size={15}/>{label}
        </button>)}
      </div>
      <p className="dw-app-hint">{prefs.view==="icon"?"单击图标展开。保留原布局，编辑时恢复网格。":
        prefs.view==="list"?"按格子顺序排列。空间不足时，点击展开查看全部。":
          "按桌面位置排列。拖动图标或在编辑模式用方向键换位。"}</p>
      {error && <p role="alert">{error}</p>}
      {apps.length>0&&<Input type="search" value={query} aria-label="搜索容器中的应用" placeholder="搜索容器中的应用"
        onChange={event=>setQuery(event.target.value)}
        onKeyDown={event=>{
          if(event.nativeEvent.isComposing)return;
          if(event.key==="Enter"&&!busy&&matches.length===1&&matches[0].entry){event.preventDefault();onLaunch(matches[0]);}
          if(event.key==="Escape"&&query){event.preventDefault();setQuery("");}
        }}/>}
      {!snapshot.catalog.shortcuts && apps.length>0 && <p role="status">正在读取快捷方式…</p>}
      {snapshot.catalog.shortcuts && unavailable && <p role="status">部分应用不可用，可在「管理应用」中重新选择。</p>}
      {!matches.length ? <p className="dw-app-empty" role="status">{apps.length?"没有匹配的应用":"暂无应用，点击「管理应用」添加。"}</p>:
        <div className="dw-app-results" data-view={prefs.view} role="group" aria-label="容器内应用">
          {matches.map(app=><button type="button" key={app.id} title={app.title} disabled={busy||!app.entry}
            onClick={()=>onLaunch(app)} aria-label={app.entry?"打开"+app.title:app.title+"不可用"}>
            <ShortcutArtwork card={app.shortcut} snapshot={snapshot}/>
            <span>{app.title}{!app.entry&&snapshot.catalog.shortcuts&&<small>不可用</small>}</span>
            {prefs.view==="list"&&<ArrowUpRight size={15}/>}
          </button>)}
        </div>}
    </div>
  </Modal>;
}
