import {useEffect,useMemo,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {getCurrentWindow} from "@tauri-apps/api/window";
import type {DesktopPage,Snapshot} from "./desktopWorkbenchApi";
import type {Appearance} from "./desktopAppearance";
import {useMotionWall} from "./MotionWall";
import {useGlassSurface} from "./LiquidGlass";
import {sceneForPage} from "./sceneLayout";
import {glassTone,preferredSide,positionPreset,type Area} from "./deskPlacement";

export function useDesktopDecor(snapshot:Snapshot,page:DesktopPage|undefined,style:Appearance,visible:boolean,editing:boolean,monitorId:string|null){
  const wall=useMotionWall(snapshot.scope,page?.id,style.motion,visible,snapshot.low_memory,style.backgrounds);
  const [field,sampled]=useState<Uint8Array>();
  const [icons,setIcons]=useState<Area[]>([]);
  const [size,setSize]=useState(()=>({width:window.innerWidth,height:window.innerHeight}));
  const scene=sceneForPage(page);
  const enabled=visible&&!snapshot.low_memory;
  const glass=useGlassSurface(enabled&&style.material!=="frosted",style.motion,undefined,monitorId,enabled?sampled:undefined);
  useEffect(()=>{
    const resize=()=>setSize({width:window.innerWidth,height:window.innerHeight});
    window.addEventListener("resize",resize);
    return ()=>window.removeEventListener("resize",resize);
  },[]);
  useEffect(()=>{
    if(!visible||editing||!scene||!window.__TAURI_INTERNALS__)return;
    let active=true;
    const read=async()=>{
      // Reuse the organizer's read grant; a missing grant leaves Explorer alone.
      const areas=await invoke<Area[]>("desktop_organizer_occupancy");
      if(!areas?.length)return [];
      const panel=getCurrentWindow();
      const [origin,scale]=await Promise.all([panel.innerPosition(),panel.scaleFactor()]);
      return areas.map(a=>({x:(a.x-origin.x)/scale,y:(a.y-origin.y)/scale,width:a.width/scale,height:a.height/scale}));
    };
    void read().catch(()=>[]).then(items=>{if(active)setIcons(items);});
    return ()=>{active=false;};
  },[scene,visible,editing,monitorId,size,snapshot.scope]);
  const side=useMemo(()=>preferredSide({...size,icons,gap:style.gap??6},field,scene?.id==="focus"?6:10),[icons,size,style.gap,field,scene]);
  const displayPage=useMemo(()=>page&&!editing?positionPreset(page,side):page,[page,side,editing]);
  const theme=wall.animated?"aurora":style.mode==="light"||style.mode==="mint"?"daylight":
    style.mode==="dark"||style.mode==="airy"?"night":wall.backdrop??(style.mode==="glass"?glassTone(field):undefined);
  return {wall,displayPage,theme,side,glass};
}
