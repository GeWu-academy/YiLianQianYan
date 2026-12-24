import {useEffect, useRef} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {columns, rows, coverCrop, refract} from "./glassOptics";
import "./liquidGlass.css";

const accessibility="(prefers-reduced-transparency:reduce), (prefers-contrast:more), (forced-colors:active)";

async function wallpaper(url:string|undefined,aspect:number) {
  if(!url){
    if(!window.__TAURI_INTERNALS__) return;
    const bytes=await invoke<ArrayBuffer>("desktop_workbench_glass");
    if(bytes.byteLength===columns*rows*3) return new Uint8Array(bytes);
    return;
  }
  const image=new Image();
  image.src=url;
  await image.decode();
  const canvas=document.createElement("canvas");
  canvas.width=columns;
  canvas.height=rows;
  const ctx=canvas.getContext("2d")!;
  const crop=coverCrop(image.naturalWidth,image.naturalHeight,aspect);
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(image,crop.x,crop.y,crop.w,crop.h,0,0,columns,rows);
  const rgba=ctx.getImageData(0,0,columns,rows).data;
  const rgb=new Uint8Array(columns*rows*3);
  for(let i=0,j=0;i<rgba.length;i+=4){
    rgb[j++]=rgba[i];rgb[j++]=rgba[i+1];rgb[j++]=rgba[i+2];
  }
  return rgb;
}

export function GlassLens(){
  return <span className="dw-lens" aria-hidden="true"><canvas/></span>;
}

// One observer and one pointer handler per workbench. Moving light is a CSS
// overlay. The bitmap only changes when geometry or the wallpaper changes.
export function useGlassSurface<T extends HTMLElement = HTMLElement>(enabled:boolean, motion:boolean, url?:string, monitor?:string|null,onPalette?:(sample?:Uint8Array)=>void) {
  const root=useRef<T>(null);
  useEffect(()=>{
    const el=root.current;
    if(!el||(!enabled&&!onPalette))return;
    const contrast=matchMedia(accessibility);
    const reduced=matchMedia("(prefers-reduced-motion:reduce)");
    const cache=new WeakMap<HTMLCanvasElement,string>();
    let sequence=0, frame=0, timer=0, glow=0;
    let field:Uint8Array|undefined;
    let current:HTMLElement|null=null;
    function draw(){
      frame=0;
      if(!field||!el)return;
      const area=el.getBoundingClientRect();
      if(!area.width||!area.height)return;
      const tiles=Array.from(el.querySelectorAll<HTMLCanvasElement>(".dw-lens > canvas")).flatMap(canvas=>{
        const lens=canvas.parentElement!;
        const {left,top,width,height}=lens.getBoundingClientRect();
        if(!width||!height||left+width<area.left||top+height<area.top||left>area.right||top>area.bottom)return [];
        const x=left-area.left, y=top-area.top;
        const radius=parseFloat(getComputedStyle(lens).borderTopLeftRadius)||0;
        const stamp=[sequence,x,y,width,height,radius].join(",");
        if(cache.get(canvas)===stamp)return [];
        return [{canvas,stamp,box:{x,y,width,height,radius}}];
      });
      for(const {canvas,stamp,box} of tiles){
        const context=canvas.getContext("2d");
        if(!context)continue;
        const scale=Math.min(1,340/Math.max(box.width,box.height));
        canvas.width=Math.max(1,Math.round(box.width*scale));
        canvas.height=Math.max(1,Math.round(box.height*scale));
        const pixels=context.createImageData(canvas.width,canvas.height);
        const brightness=refract(field,box,area,pixels);
        canvas.parentElement!.dataset.light=brightness>=145?"bright":"shadow";
        context.putImageData(pixels,0,0);
        cache.set(canvas,stamp);
        canvas.dataset.ready="true";
      }
    }
    const queue=()=>{if(!frame&&field)frame=requestAnimationFrame(draw);};
    const reload=()=>{
      const epoch=++sequence;
      clearTimeout(timer);
      field=undefined;
      el.querySelectorAll<HTMLCanvasElement>(".dw-lens canvas").forEach(c=>delete c.dataset.ready);
      if((contrast.matches&&!onPalette)||document.hidden)return;
      timer=window.setTimeout(async()=>{
        const next=await wallpaper(url,el.clientWidth/el.clientHeight).catch(()=>undefined);
        if(sequence!==epoch)return;
        onPalette?.(next);
        if(enabled&&!contrast.matches&&next){field=next;queue();}
      },90);
    };
    const size=new ResizeObserver(reload);
    size.observe(el);
    const layout=new MutationObserver(records=>{
      if(records.some(r=>r.type==="childList"||!(r.target instanceof Element&&r.target.matches(".dw-lens,.dw-motion-wall"))))queue();
    });
    layout.observe(el,{childList:true,subtree:true,attributes:true,attributeFilter:["style","data-density","data-no-background","data-icon-tile","data-compact-card"]});
    const clear=()=>{
      cancelAnimationFrame(glow);
      if(current){current.style.removeProperty("--lx");current.style.removeProperty("--ly");}
      current=null;
    };
    const follow=(event:PointerEvent)=>{
      if(reduced.matches||contrast.matches||event.buttons||event.pointerType==="touch")return;
      const tile=(event.target as Element).closest(".dw-card,.dw-material-sample");
      const lens=tile?.querySelector<HTMLElement>(":scope > .dw-lens");
      if(current!==lens)clear();
      if(!lens)return;
      current=lens;
      cancelAnimationFrame(glow);
      glow=requestAnimationFrame(()=>{
        const rect=lens.getBoundingClientRect();
        lens.style.setProperty("--lx",Math.round(event.clientX-rect.left)+"px");
        lens.style.setProperty("--ly",Math.round(event.clientY-rect.top)+"px");
      });
    };
    const scroll=(event:Event)=>{if((event.target as Element).matches(".dw-scroll"))queue();};
    const stop=(!url && window.__TAURI_INTERNALS__)?listen("desktop-workbench:wallpaper",reload).catch(()=>undefined):undefined;
    if(motion)el.addEventListener("pointermove",follow);
    el.addEventListener("pointerleave",clear);
    el.addEventListener("scroll",scroll,true);
    contrast.addEventListener("change",reload);
    reduced.addEventListener("change",clear);
    document.addEventListener("visibilitychange",reload);
    return ()=>{
      ++sequence;
      clear();clearTimeout(timer);cancelAnimationFrame(frame);
      void stop?.then(fn=>fn?.());
      size.disconnect();layout.disconnect();
      el.removeEventListener("pointermove",follow);
      el.removeEventListener("pointerleave",clear);
      el.removeEventListener("scroll",scroll,true);
      contrast.removeEventListener("change",reload);
      reduced.removeEventListener("change",clear);
      document.removeEventListener("visibilitychange",reload);
      el.querySelectorAll<HTMLCanvasElement>(".dw-lens canvas").forEach(c=>delete c.dataset.ready);
    };
  },[enabled,motion,url,monitor,onPalette]);
  return root;
}
