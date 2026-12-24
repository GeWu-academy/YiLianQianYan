import {useCallback,useEffect,useMemo,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Button,Modal} from "../../components/ui";
import type {Layout,Snapshot} from "./desktopWorkbenchApi";
import {DESKTOP_ROWS,initialDesktopLayout,pageOnMonitor} from "./workbenchGrid";
import {arrangeSurface,bindings,type SurfaceIcon} from "./surfaceIcons";
import DesktopIconMode,{iconFailure,iconStateKey,useIconMode,writeIconPref} from "./DesktopIconMode";
import {WindowPreferences} from "./WindowPreferences";

export function useSurfaceIcons(raw:Snapshot,columns:number,monitor:string|null,monitors:string[],visible:boolean){
  const {key,enabled,hidden,refresh}=useIconMode(raw.scope);
  const [source,setSource]=useState<{monitor:string|null;items:SurfaceIcon[]}>();
  useEffect(()=>{
    if(!enabled||!visible||!window.__TAURI_INTERNALS__||!navigator.userAgent.includes("Windows")){
      setSource(undefined);
      return;
    }
    const status=(msg:string)=>writeIconPref(iconStateKey(raw.scope),msg);
    let live=true,running=false,failed=false;
    const fallback=()=>{
      if(!live)return;
      setSource(undefined);
      status("已保留系统图标，可刷新重试");
    };
    const lost=()=>{failed=true;fallback();};
    const scan=async()=>{
      if(!live||running||failed)return;
      running=true;
      try{
        const items=await invoke<SurfaceIcon[]>("desktop_surface_icons");
        if(!live||failed)return;
        if(!items?.length){setSource(undefined);status("当前屏幕没有可用的桌面项目");return;}
        setSource(previous=>previous?.monitor===monitor&&JSON.stringify(previous.items)===JSON.stringify(items)?previous:{monitor,items});
        status("已读取 "+items.length+" 个桌面项目");
      }catch{fallback();}
      finally{running=false;}
    };
    status("正在同步桌面图标…");
    window.addEventListener(iconFailure,lost);
    void scan();
    const startup=window.setTimeout(scan,1800);
    const poll=window.setInterval(scan,20000);
    window.addEventListener("focus",scan);
    return ()=>{
      live=false;clearInterval(poll);clearTimeout(startup);
      window.removeEventListener(iconFailure,lost);
      window.removeEventListener("focus",scan);
    };
  },[raw.scope,enabled,visible,monitor,refresh]);
  const entries=enabled&&visible&&source?.monitor===monitor?source.items:undefined;
  const first=pageOnMonitor(raw.layout.pages,monitor,monitors)[0];
  const layout=useMemo(()=>{
    const base=initialDesktopLayout(raw.layout,raw.revision,columns);
    if(!entries)return base;
    return arrangeSurface(base,first?.id,entries,columns,DESKTOP_ROWS,hidden.split(",").filter(Boolean));
  },[raw.layout,raw.revision,first?.id,entries,columns,hidden]);
  const snapshot=useMemo(()=>{
    if(!entries)return raw;
    const catalog=new Map(raw.catalog.shortcuts?.map(item=>[item.id,item]));
    const desktop=entries.map(item=>({...catalog.get(item.id),...item}));
    for(const item of entries)catalog.delete(item.id);
    return {...raw,desktopIcons:true,catalog:{...raw.catalog,shortcuts:[...desktop,...catalog.values()]}};
  },[raw,entries]);
  const saved=useCallback((next:Layout)=>{
    if(!entries)return;
    const before=bindings(layout),after=bindings(next);
    const removed=entries.filter(item=>before.has(item.id)&&!after.has(item.id)).map(item=>item.id);
    const value=[...new Set([...hidden.split(",").filter(Boolean),...removed])].filter(id=>!after.has(id)).join(",");
    if(value!==hidden)writeIconPref(key+".hidden",value);
  },[entries,hidden,key,layout]);
  return {snapshot,layout,managed:!!entries,saved,settings:(close:()=>void,editing:boolean)=>
    <Modal open title="桌面偏好" layout="compact" onClose={close}
      footer={<Button size="sm" onClick={close}>关闭</Button>}>
      <div className="dw-preferences">
        <DesktopIconMode scope={raw.scope} busy={editing}/>
        <WindowPreferences/>
      </div>
    </Modal>};
}
