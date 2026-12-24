import {Check,ClipboardCheck,Gamepad2,House,Images,LayoutGrid,Music2,PanelsTopLeft,Settings2} from "lucide-react";
import type {DesktopPage} from "./desktopWorkbenchApi";
import {collections,isCurated,presetName,presets,layoutTitle,type Arrangement} from "./sceneLayout";
import {savedArrangement} from "./layoutSelection";

export default function LayoutMenuItems({pages,pageId,choose,select,settings}:{
  pages:DesktopPage[];pageId?:string;
  choose?:(choice:Arrangement)=>void;select:(id:string)=>void;settings:()=>void;
}){
  const curated=isCurated(pages);
  const names=curated?[]:[...presets,...collections.filter(s=>s.id!=="music")];
  const rest=choose?pages.filter(p=>!names.some(s=>savedArrangement(pages,s)?.id===p.id)):pages;
  function option(key:string,label:string,Icon:typeof House,current:boolean,activate:()=>void){
    return <button type="button" role="menuitemradio" key={key} className="dw-menu-item"
      aria-checked={current} onClick={activate}><Icon size={15} aria-hidden="true"/>
      <span className="dw-menu-item-label">{label}</span>
      {current&&<Check size={15} aria-hidden="true"/>}
    </button>;
  }
  return <>
    {choose&&names.map((s,i)=>{
      const p=savedArrangement(pages,s);
      return option("preset-"+s.id,presetName(s),[ClipboardCheck,PanelsTopLeft,Music2,LayoutGrid,Gamepad2,Images][i],
        !!p&&p.id===pageId,()=>p?select(p.id):choose(s));
    })}
    {choose&&names.length>0&&rest.length>0&&<hr role="separator"/>}
    {rest.map(p=>option("layout-"+p.id,p===pages[0]&&choose&&!curated?"原布局":layoutTitle(p),curated&&p.id.startsWith("studio-arcade-")?Gamepad2:House,p.id===pageId,()=>select(p.id)))}
    {choose&&<><hr role="separator"/><button type="button" role="menuitem" className="dw-menu-item" onClick={settings}>
      <Settings2 size={15}/><span className="dw-menu-item-label">外观与布局</span>
    </button></>}
  </>;
}
