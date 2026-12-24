import {useSyncExternalStore} from "react";
import {Grid2X2,RefreshCw} from "lucide-react";

const eventName="yilian:desktop-icons";
const storageKey=(scope:string)=>"yilian.surface."+scope;
export const iconFailure="yilian:icon-surface-failed";
export const iconStateKey=(scope:string)=>storageKey(scope)+".status";
function subscribe(refresh:()=>void){
  window.addEventListener("storage",refresh);
  window.addEventListener(eventName,refresh);
  return ()=>{window.removeEventListener("storage",refresh);window.removeEventListener(eventName,refresh);};
}
export function writeIconPref(key:string,value:string){
  localStorage.setItem(key,value);
  window.dispatchEvent(new Event(eventName));
}
function useSaved(key:string){
  return useSyncExternalStore(subscribe,()=>localStorage.getItem(key)??"",()=>"");
}
export function useIconMode(scope:string){
  const key=storageKey(scope);
  const enabled=useSaved(key)!=="off";
  const hidden=useSaved(key+".hidden");
  const refresh=useSaved(key+".refresh");
  return {key,enabled,hidden,refresh};
}

export default function DesktopIconMode({scope,busy=false,open=true}:{scope:string;busy?:boolean;open?:boolean}){
  const {key,enabled,hidden}=useIconMode(scope);
  const status=useSaved(iconStateKey(scope));
  return <section className="dw-mode-icons" aria-label="桌面图标显示">
    <label><Grid2X2 size={16} aria-hidden="true"/>美化桌面图标
      <input type="checkbox" role="switch" checked={enabled} disabled={busy}
        onChange={e=>writeIconPref(key,e.target.checked?"on":"off")}/>
    </label>
    <p>{enabled?"原布局使用忆涟图标，保留 Windows 壁纸。容器中已有的快捷方式不会重复铺开。":"正在使用 Windows 系统图标，原有美化布局会保留。"}</p>
    {enabled&&open&&<div>
      <span role="status">{status||"等待桌面组件就绪"}</span>
      <button type="button" disabled={busy} onClick={()=>writeIconPref(key+".refresh",String(Date.now()))}><RefreshCw size={13}/>刷新图标</button>
      {hidden&&<button type="button" disabled={busy} onClick={()=>writeIconPref(key+".hidden","")}>恢复已隐藏图标</button>}
    </div>}
  </section>;
}
