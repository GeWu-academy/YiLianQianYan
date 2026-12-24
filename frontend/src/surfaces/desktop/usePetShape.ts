import {useEffect,type RefObject} from "react";
import {invoke} from "@tauri-apps/api/core";
import {silhouette} from "./petShape";

export function usePetShape(surface:RefObject<HTMLElement>,onError:(message:string)=>void){
  useEffect(()=>{
    const node=surface.current;
    if(!node||!window.__TAURI_INTERNALS__||!navigator.userAgent.includes("Windows"))return;
    const sample=document.createElement("canvas");
    const ctx=sample.getContext("2d",{willReadFrequently:true})!;
    let busy=false,last="",alive=true,failed=false;
    async function publish(){
      if(!node||!alive||busy||document.hidden)return;
      const w=window.innerWidth,h=window.innerHeight;
      if(!w||!h)return;
      const art=node.querySelector<HTMLCanvasElement>(".desktop-pet-cubism[data-model-ready],.pet-artwork[data-painted]");
      if(sample.width!==w||sample.height!==h){sample.width=w;sample.height=h;}
      ctx.clearRect(0,0,w,h);
      if(art&&art.width&&art.height){
        const rect=art.getBoundingClientRect();
        ctx.drawImage(art,rect.left,rect.top,rect.width,rect.height);
      }
      for(const el of node.querySelectorAll<HTMLElement>(".desktop-pet-close,.desktop-pet-bubble,.desktop-pet-error")){
        if(getComputedStyle(el).opacity==="0")continue;
        const r=el.getBoundingClientRect();
        ctx.beginPath();
        ctx.roundRect(r.left,r.top,r.width,r.height,parseFloat(getComputedStyle(el).borderRadius)||0);
        ctx.fill();
      }
      const runs=silhouette(ctx.getImageData(0,0,w,h).data,w,h);
      // Don't blank out an animated pet between consecutive clip loads.
      if(!runs.length&&last)return;
      const next=w+"/"+h+"/"+runs.join(";");
      if(last===next)return;
      busy=true;
      try{
        await invoke("desktop_pet_regions",{width:w,height:h,runs});
        last=next;
      }catch{
        if(!failed&&alive)onError("桌宠轮廓未生效，请重新打开。");
        failed=true;
      }finally{busy=false;}
    }
    const refresh=()=>void publish();
    const timer=window.setInterval(refresh,64);
    const observer=new MutationObserver(refresh);
    observer.observe(node,{childList:true,subtree:true,attributeFilter:["data-painted","data-model-ready","data-reveal"]});
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("resize",refresh);
    return ()=>{alive=false;clearInterval(timer);observer.disconnect();document.removeEventListener("visibilitychange",refresh);window.removeEventListener("resize",refresh);};
  },[surface,onError]);
}
