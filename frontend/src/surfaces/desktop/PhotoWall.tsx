import {useEffect,useRef,useState} from "react";
import {ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,Expand,GalleryHorizontalEnd,Images,LayoutGrid,Pause,Play,Plus,Trash2,X} from "lucide-react";
import {ConfirmDialog} from "../../components/ui";
import {readSlide,useImageUrl,useSceneImages,type Slide} from "./sceneImages";
import "./photoWall.css";

type Sample={sample:number;name:string;id:string};
const samples:Sample[]=["湖畔","花野","赤岩","林雾","远航","余晖"].map((name,sample)=>({name,sample,id:"sample"+sample}));
function Photo({item,fit=false}:{item:Slide|Sample;fit?:boolean}){
  const src=useImageUrl("image" in item?item.image:undefined);
  if("sample" in item)return <span className="pw-sample" aria-hidden="true"><i style={{backgroundPosition:(item.sample%3)*50+"% "+(item.sample<3?0:100)+"%"}}/></span>;
  return src?<img draggable={false} src={src} alt="" style={{objectFit:fit?"contain":"cover"}}/>:null;
}
export default function PhotoWall({scope,pageId,visible,motion,lowMemory}:{
  scope:string;pageId:string;visible:boolean;motion:boolean;lowMemory:boolean
}){
  const {items,loading,writing,error,change,retry}=useSceneImages(scope,pageId);
  const [pick,setPick]=useState(0);
  const [expanded,show]=useState(false);
  const [playing,play]=useState(false);
  const [confirm,remove]=useState(false);
  const [notice,tell]=useState("");
  const [hidden,setHidden]=useState(()=>document.hidden);
  const input=useRef<HTMLInputElement>(null);
  const wall=useRef<HTMLElement>(null);
  const list=items.length?items:samples;
  const index=Math.min(pick,list.length-1);
  const focused=list[index];
  const offset=Math.floor(index/6)*6;
  const batch=list.slice(offset,offset+6);
  const paused=hidden||!visible||lowMemory||confirm||writing;
  useEffect(()=>{
    const update=()=>setHidden(document.hidden);
    document.addEventListener("visibilitychange",update);
    return ()=>document.removeEventListener("visibilitychange",update);
  },[]);
  useEffect(()=>{
    if(!playing||paused||list.length<2)return;
    const timer=window.setInterval(()=>setPick(n=>(n+1)%list.length),5000);
    return ()=>clearInterval(timer);
  },[playing,paused,list.length]);
  const move=(direction:number)=>setPick((index+direction+list.length)%list.length);
  function close(){show(false);play(false);requestAnimationFrame(()=>wall.current?.querySelector<HTMLButtonElement>('[data-thumb="'+index+'"]')?.focus());}
  async function add(files:File[]){
    if(!files.length)return;
    tell("");play(false);
    let skipped=0;
    const ok=await change(async()=>{
      const next=items.slice();
      for(const file of files){
        try{next.push(await readSlide(file));}catch{skipped++;}
      }
      if(next.length===items.length)throw new Error("图片无法读取，请换用 JPG、PNG 或 WebP 文件。");
      return next;
    });
    if(ok){
      setPick(items.length);
      if(skipped)tell("已跳过 "+skipped+" 张无法读取的图片。");
    }
  }
  async function reorder(step:number){
    const next=items.slice();
    const to=index+step;
    [next[index],next[to]]=[next[to],next[index]];
    if(await change(()=>next))setPick(to);
  }
  return <section data-desktop-region="" ref={wall} className="media-glass pw-wall" aria-label="照片墙" aria-busy={writing}
    onKeyDown={e=>{
      if(!expanded||confirm)return;
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();move(e.key==="ArrowLeft"?-1:1);}
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close();}
    }}>
    <header className="media-head">
      <h2><Images/>照片墙</h2>
      {!loading&&<span className="media-muted">{items.length?items.length+" 张":"示例相册"}</span>}
      <div className="media-actions">
        {expanded&&<button type="button" aria-label="返回拼贴" title="返回拼贴" onClick={close}><LayoutGrid/></button>}
        <button type="button" disabled={loading||writing||list.length<2||lowMemory} title={playing?"暂停轮播":"每 5 秒切换"} aria-label={playing?"暂停轮播":"开始轮播"}
          onClick={()=>{show(true);play(!playing);}}>{playing?<Pause/>:<Play/>}</button>
        <input hidden type="file" multiple accept="image/png,image/jpeg,image/webp,image/avif,image/bmp,image/gif" ref={input} aria-label="选择本机照片"
          onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value="";void add(files);}}/>
        <button type="button" className="media-primary" title="添加照片" disabled={loading||writing} onClick={()=>input.current?.click()}><Plus/>{writing?"导入中":"添加照片"}</button>
      </div>
    </header>
    {error&&<p role="alert" className="media-feedback">{error}{loading&&<button onClick={retry}>重试</button>}</p>}
    {notice&&<button className="media-feedback" onClick={()=>tell("")}>{notice} ×</button>}
    {loading?!error&&<p role="status">正在读取照片…</p>:expanded?
      <div className="pw-view">
        <div className="pw-large" data-motion={motion&&!lowMemory} key={focused.id}><Photo item={focused} fit/></div>
        <button type="button" aria-label="上一张" disabled={list.length<2} onClick={()=>move(-1)}><ChevronLeft/></button>
        <button type="button" aria-label="下一张" disabled={list.length<2} onClick={()=>move(1)}><ChevronRight/></button>
        <button type="button" aria-label="关闭大图" onClick={close}><X/></button>
      </div>:
      <div className="pw-grid" data-size={batch.length}>
        {batch.map((item,i)=><button type="button" key={item.id} aria-label={"查看照片 "+item.name} data-thumb={offset+i}
          onClick={()=>{setPick(offset+i);show(true);requestAnimationFrame(()=>wall.current?.querySelector<HTMLButtonElement>('[aria-label="关闭大图"]')?.focus());}}>
          <Photo item={item}/><span className="pw-open"><Expand size={15}/></span>
        </button>)}
      </div>}
    {!loading&&<footer className="media-foot">
      <span title={expanded?focused.name:undefined}>{expanded?(index+1)+" / "+list.length+"　"+focused.name:"所选照片的展示副本仅保存在本机"}</span>
      {expanded&&items.length>0?<div className="media-actions">
        <button type="button" aria-label="前移照片" title="前移" disabled={writing||playing||index===0} onClick={()=>void reorder(-1)}><ArrowLeft/></button>
        <button type="button" aria-label="后移照片" title="后移" disabled={writing||playing||index===items.length-1} onClick={()=>void reorder(1)}><ArrowRight/></button>
        <button type="button" aria-label="移除照片" title="移除照片" disabled={writing} onClick={()=>{play(false);remove(true);}}><Trash2/></button>
      </div>:!expanded&&list.length>6?<div className="media-actions">
        <button type="button" aria-label="上一组" disabled={!offset} onClick={()=>setPick(offset-6)}><ChevronLeft/></button>
        {offset/6+1} / {Math.ceil(list.length/6)}
        <button type="button" aria-label="下一组" disabled={offset+6>=list.length} onClick={()=>setPick(offset+6)}><ChevronRight/></button>
      </div>:<GalleryHorizontalEnd size={17}/>}
    </footer>}
    <ConfirmDialog open={confirm} title="移除照片" description={"从这面照片墙移除「"+focused.name+"」？本机原文件会保留。"} confirmLabel="移除"
      loading={writing} onCancel={()=>remove(false)} onConfirm={async()=>{
        const ok=await change(()=>items.filter(item=>item.id!==focused.id));
        remove(false);
        if(ok){setPick(Math.max(0,Math.min(index,items.length-2)));if(items.length===1)close();}
      }}/>
  </section>;
}
