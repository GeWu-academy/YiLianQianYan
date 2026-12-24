import {useEffect,useRef,useState} from "react";

// Only manually selected, downsampled local copies. Neither images nor absolute
// file paths are exported with layouts and no download or upload is required.
export type Slide={id:string;name:string;image:Blob};
const store="images";
function openLibrary(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const db=indexedDB.open("yilian.desktop.images",1);
    db.onupgradeneeded=()=>db.result.createObjectStore(store);
    db.onsuccess=()=>resolve(db.result);
    db.onerror=()=>reject(db.error);
  });
}
async function access(scope:string,page:string,write?:Slide[]){
  const db=await openLibrary();
  try{
    return await new Promise<Slide[]>((resolve,reject)=>{
      const key=[scope,page];
      const tx=db.transaction(store,write?"readwrite":"readonly");
      const collection=tx.objectStore(store);
      if(write) {
        if(write.length)collection.put(write,key);
        else collection.delete(key);
      }
      const req=collection.get(key);
      tx.oncomplete=()=>resolve(req.result??[]);
      tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close();}
}
export const clearSceneImages=(scope:string,page:string)=>access(scope,page,[]);
export async function readSlide(file:File,id:string=crypto.randomUUID()):Promise<Slide>{
  if(!/^image\/(?:png|jpeg|webp|avif|bmp|gif)$/i.test(file.type))throw new Error("请选择 JPG、PNG、WebP、AVIF、BMP 或 GIF 图片。");
  const bitmap=await createImageBitmap(file);
  try{
    const ratio=Math.min(1,2400/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*ratio));
    canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
    const ctx=canvas.getContext("2d");
    if(!ctx)throw new Error("无法处理图片");
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const image=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("无法保存图片")),"image/webp",.9));
    return {id,name:file.name,image};
  }finally{bitmap.close();}
}

export function useSceneImages(scope:string,page:string) {
  const [items,setItems]=useState<Slide[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [retry,again]=useState(0);
  const [writing,setWriting]=useState(false);
  const active=useRef(false);
  useEffect(()=>{
    let alive=true;
    active.current=true;
    setLoading(true); setItems([]); setError("");
    void access(scope,page).then(result=>{
      if(alive){setItems(result);setLoading(false);}
    },()=>{if(alive)setError("本机图片暂时无法读取。");});
    return ()=>{alive=false;active.current=false;};
  },[scope,page,retry]);
  async function change(update:()=>Promise<Slide[]>|Slide[]){
    if(writing||loading)return false;
    setWriting(true); setError("");
    try{
      const next=await update();
      if(!active.current)return false;
      const saved=await access(scope,page,next);
      if(active.current)setItems(saved);
      return true;
    }catch(cause){
      if(active.current)setError(cause instanceof Error&&!(cause instanceof DOMException)?cause.message:"未能保存。请检查图片格式和本机剩余空间。");
      return false;
    }finally{if(active.current)setWriting(false);}
  }
  return {items,loading,writing,error,change,retry:()=>again(n=>n+1)};
}
export function useImageUrl(blob?:Blob){
  const [stored,set]=useState<{image:Blob;src:string}>();
  useEffect(()=>{
    if(!blob)return;
    const src=URL.createObjectURL(blob);
    set({image:blob,src});
    return ()=>URL.revokeObjectURL(src);
  },[blob]);
  return stored?.image===blob?stored?.src:undefined;
}
