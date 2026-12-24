import {createContext,useContext,useCallback, useEffect, useId, useState, useSyncExternalStore} from "react";
import {Image,Monitor,Pause,Play,Waves} from "lucide-react";
import {pageBackdrops,useWorkbenchAppearance,type Appearance} from "./desktopAppearance";
import {colors,motionLimit,motionWallKey,readWall,wallState,type WallPreference,type WallState,type Colorway} from "./motionWallModel";
import "./motionWall.css";

const localChange="yilian:motion-wall-changed";

function useWallPreference(scope:string,page?:string){
  const key=page?motionWallKey(scope,page):null;
  const subscribe=useCallback((update:()=>void)=>{
    if(!key)return ()=>{};
    const external=(event:StorageEvent)=>{if(event.key===key||event.key===null)update();};
    const local=(event:Event)=>{if((event as CustomEvent).detail===key)update();};
    window.addEventListener("storage",external);
    window.addEventListener(localChange,local);
    return ()=>{window.removeEventListener("storage",external);window.removeEventListener(localChange,local);};
  },[key]);
  const raw=useSyncExternalStore(subscribe,()=>key?localStorage.getItem(key):null,()=>null);
  const pref=readWall(raw,page);
  const [failed,setFailed]=useState<string>();
  function save(change:Partial<WallPreference>){
    if(!key)return;
    try {
      localStorage.setItem(key,JSON.stringify({...pref,...change}));
      window.dispatchEvent(new CustomEvent(localChange,{detail:key}));
      setFailed(undefined);
    }catch{setFailed(key);}
  }
  return {pref,save,failed:failed===key};
}

interface Battery extends EventTarget{charging:boolean;level:number}
function usePlaybackLimit(active:boolean,motion:boolean,visible:boolean,lowMemory:boolean){
  const [hidden,setHidden]=useState(()=>typeof document!=="undefined"&&document.hidden);
  const [reduced,setReduced]=useState(false);
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    if(!active)return;
    let live=true;
    const media=matchMedia("(prefers-reduced-motion:reduce)");
    const readMedia=()=>setReduced(media.matches);
    const readVisibility=()=>setHidden(document.hidden);
    readMedia();
    readVisibility();
    document.addEventListener("visibilitychange",readVisibility);
    media.addEventListener("change",readMedia);
    let battery:Battery|undefined;
    const readLevel=()=>setSaving(!!battery&&!battery.charging&&battery.level<=.2);
    const power=navigator as Navigator&{getBattery?:()=>Promise<Battery>};
    power.getBattery?.().then(device=>{
      if(!live)return;
      battery=device;
      readLevel();
      device.addEventListener("levelchange",readLevel);
      device.addEventListener("chargingchange",readLevel);
    }).catch(()=>{ /* Battery status is optional in desktop WebViews. */ });
    return ()=>{
      live=false;
      media.removeEventListener("change",readMedia);
      document.removeEventListener("visibilitychange",readVisibility);
      battery?.removeEventListener("levelchange",readLevel);
      battery?.removeEventListener("chargingchange",readLevel);
    };
  },[active]);
  return motionLimit(visible&&!hidden,motion,lowMemory,reduced,saving);
}

export function useMotionWall(scope:string,pageId:string|undefined,motion:boolean,visible:boolean,
  lowMemory:boolean,backgrounds:Appearance["backgrounds"]):WallState{
  const {pref}=useWallPreference(scope,pageId);
  const limit=usePlaybackLimit(pref.mode==="flow",motion,visible,lowMemory);
  return wallState(pageId,pref,pageId?backgrounds[pageId]:undefined,!limit);
}

// A ribbon of light with independent near and far layers. Only transforms and
// opacity animate, with no frame timer or fullscreen canvas readback.
function LightRibbons(){
  const id=useId();
  return <svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id={id+"-edge"} x1="0" y1="0" x2="1" y2=".16">
        <stop className="mw-crest" stopOpacity=".05"/>
        <stop offset=".27" className="mw-crest"/>
        <stop offset=".47" stopColor="white"/>
        <stop offset=".72" className="mw-flare"/>
        <stop offset="1" className="mw-flare" stopOpacity=".04"/>
      </linearGradient>
      <linearGradient id={id+"-haze"} x1="0" y1="0" x2="0" y2="1">
        <stop className="mw-crest" stopOpacity=".37"/>
        <stop offset=".52" className="mw-lake" stopOpacity=".07"/>
        <stop offset="1" className="mw-flare" stopOpacity="0"/>
      </linearGradient>
    </defs>
    <path d="M-280,750C345,860 446,54 1025,314S1712,420 1970,25V1130H-280Z" fill={"url(#"+id+"-haze)"}/>
    <g fill="none" stroke={"url(#"+id+"-edge)"}>
      {Array.from({length:20},(_,i)=><path key={i}
        d={`M-280,${750+i*9}C345,${860-i*23} 446,${54+i*22} 1025,${314+i*10}S1712,${420+i*3} 1970,${25-i*4}`}
        strokeWidth={i===0 ? 2.1 : 1} opacity={i===0 ? .75 : .31-i*.013}/>)}
    </g>
  </svg>;
}

export function MotionWall({wall}:{wall:WallState}){
  if(!wall.animated)return null;
  return <div className="dw-page-wall dw-motion-wall" aria-hidden="true"
    data-playing={wall.playing} data-wall-color={wall.color}>
    <div className="mw-light"/>
    <div className="mw-band"><LightRibbons/></div>
    <div className="mw-band mw-reflection"><LightRibbons/></div>
    <div className="mw-pulse"/>
  </div>;
}

export const WidgetMaterial=createContext<WallState|undefined>(undefined);
export function WidgetLight(){
  const wall=useContext(WidgetMaterial);
  if(!wall||wall.follow)return null;
  if(wall.animated)return <MotionWall wall={wall}/>;
  return wall.backdrop?<div aria-hidden="true" className="dw-widget-image" style={{backgroundImage:"url("+pageBackdrops[wall.backdrop].url+")"}}/>:null;
}

const modes=[
  ["system","原生玻璃",Monitor],["scene","组件底图",Image],["flow","局部流光",Waves],
] as const;
export function MotionWallControls({scope,pageId,lowMemory=false,motion}:{scope:string;pageId:string;lowMemory?:boolean;motion?:boolean}){
  const {pref,save,failed}=useWallPreference(scope,pageId);
  const {appearance}=useWorkbenchAppearance(scope);
  const flow=pref.mode==="flow";
  const limit=usePlaybackLimit(flow,motion??appearance.motion,true,lowMemory);
  return <section className="mw-settings" aria-label="组件背景" data-source={pref.mode}>
    <div role="group" aria-label="组件材质来源" className="mw-modes">
      {modes.map(([mode,title,Icon])=><button key={mode} type="button" aria-pressed={pref.mode===mode}
        onClick={()=>save({mode})}><Icon size={15}/>{title}</button>)}
    </div>
    {flow&&<>
      <div className="mw-preview" aria-hidden="true">
        <MotionWall wall={wallState(pageId,pref,undefined,!limit)}/>
      </div>
      <div className="mw-colors" role="group" aria-label="流光配色">
        {(Object.keys(colors) as Colorway[]).map(color=><button key={color} type="button" aria-label={colors[color]} title={colors[color]}
          data-wall-color={color} aria-pressed={pref.color===color} onClick={()=>save({color})}/>)}
        <button type="button" className="mw-toggle" disabled={!!limit} onClick={()=>save({paused:!pref.paused})}>
          {limit||pref.paused?<Play size={14}/>:<Pause size={14}/>}{limit?"流光已暂停":pref.paused?"继续流光":"暂停流光"}
        </button>
      </div>
      <p role="status">{limit|| (pref.paused?"流光已暂停。":"流光只在组件内播放，随音乐变化，隐藏后暂停。")}</p>
    </>}
    {pref.mode==="system"&&<p>玻璃随 Windows 壁纸取色，图标样式可在桌面组件中单独切换。</p>}
    {pref.mode==="scene"&&<p>图片只铺在组件内部。可在「材质、配色和细节」中更换。</p>}
    {failed&&<p role="alert">此页背景没有保存，请重试。</p>}
  </section>;
}
