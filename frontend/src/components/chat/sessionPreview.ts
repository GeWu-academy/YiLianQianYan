import {useSyncExternalStore} from "react";
const previews=new Map<string,string>();
const listeners=new Set<()=>void>();
export function updatePreview(id:string,text:string){
 const next=text.trim().slice(0,96).replace(/\s+/g," ");
 if(next===previews.get(id))return;
 previews.delete(id);
 if(next)previews.set(id,next);
 if(previews.size>60)previews.delete(previews.keys().next().value!);
 listeners.forEach(f=>f());
}
function listen(f:()=>void){listeners.add(f);return ()=>{listeners.delete(f)}}
export function usePreview(id:string){
 return useSyncExternalStore(listen,()=>previews.get(id),()=>undefined);
}
