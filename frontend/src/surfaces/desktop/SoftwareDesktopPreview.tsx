import {useEffect, useRef, useState, type PointerEvent} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {GripHorizontal, Pause, Play, X} from "lucide-react";
import "../../features/software/softwarePreview.css";

type Frame = {session_id:string; name:string; paused:boolean; png?:string; error?:string};
type Point = {x:number;y:number};
const clamp = (element:HTMLElement, point:Point) => ({
  x:Math.max(0,Math.min(window.innerWidth-element.offsetWidth,point.x)),
  y:Math.max(0,Math.min(window.innerHeight-element.offsetHeight,point.y)),
});

export default function SoftwareDesktopPreview({scope, visible}:{scope:string; visible:boolean}) {
  const [frame,setFrame]=useState<Frame|null>(null);
  const [paused,setPaused]=useState(false);
  const [position,setPosition]=useState<Point>();
  const [problem,setProblem]=useState("");
  const box=useRef<HTMLElement>(null);
  const drag=useRef<Point>();
  const [moving,setMoving]=useState(false);
  const request=useRef(0);
  useEffect(()=>{
    if (!visible || !window.__TAURI_INTERNALS__) { setFrame(null); return; }
    let disposed=false, timer=0, listening=false;
    async function update() {
      const serial=++request.current;
      let interval=4000;
      try {
        const next = await invoke<Frame|null>("desktop_workbench_request",{
          operation:"software_preview",payload:{scope,paused}
        });
        if(disposed || serial!==request.current) return;
        setFrame(next);
        setProblem("");
        if (!next) { setPaused(false); interval=listening ? 30000 : 4000; }
        else if(!paused) interval=next.paused ? 2200 : 1200;
      } catch {
        if(!disposed && serial===request.current) setFrame(null);
      } finally {
        if(!disposed && serial===request.current) timer=window.setTimeout(update,interval);
      }
    }
    function refresh(){window.clearTimeout(timer);void update();}
    const stop=listen("software-preview:changed",refresh).then(unlisten=>{
      listening=true;
      return unlisten;
    }).catch(()=>undefined);
    void update();
    return ()=>{disposed=true;window.clearTimeout(timer);void stop.then(unlisten=>unlisten?.());};
  },[visible,scope,paused]);
  useEffect(()=>{
    const element=box.current;
    if(!element)return;
    const reflow=()=>setPosition(previous=>clamp(element,previous ?? {x:window.innerWidth-element.offsetWidth-68,y:54}));
    const observer=new ResizeObserver(reflow);
    observer.observe(element);
    window.addEventListener("resize",reflow);
    return ()=>{observer.disconnect();window.removeEventListener("resize",reflow);};
  },[frame?.session_id]);
  if(!frame || !visible) return null;
  function start(event:PointerEvent<HTMLButtonElement>){
    const element=box.current;
    if (!element || event.button!==0) return;
    const rect=element.getBoundingClientRect();
    drag.current={x:event.clientX-rect.left,y:event.clientY-rect.top};
    event.currentTarget.setPointerCapture(event.pointerId);
    setMoving(true);
  }
  async function close(id:string){
    try {
      await invoke("desktop_workbench_request",{operation:"close_software_preview",payload:{scope},id});
      ++request.current;
      setFrame(null);
      setPaused(false);
    }catch{setProblem("移除失败，请重试");}
  }
  return <section className="software-desktop-preview" ref={box} aria-label={frame.name+" 桌面预览"}
    data-desktop-region="" data-desktop-fullscreen={moving || undefined}
    style={position?{left:position.x,top:position.y}:{right:68,top:54}}>
    <header>
      <button type="button" aria-label="移动预览" onPointerDown={start} onLostPointerCapture={()=>{drag.current=undefined;setMoving(false);}}
        onPointerMove={event=>{
          const start=drag.current;
          if(!start||!box.current)return;
          setPosition(clamp(box.current,{x:event.clientX-start.x,y:event.clientY-start.y}));
        }}
        onKeyDown={event=>{
          const offset=({ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowDown:[0,12],ArrowUp:[0,-12]} as Record<string,number[]>)[event.key];
          if (!offset||!box.current||!position)return;
          event.preventDefault();setPosition(clamp(box.current,{x:position.x+offset[0],y:position.y+offset[1]}));
        }}><GripHorizontal size={16}/><span>{frame.name}</span></button>
      <small>只读预览</small>
      <button type="button" aria-label={paused?"继续预览":"暂停预览"} onClick={()=>setPaused(!paused)}>
        {paused?<Play size={15}/>:<Pause size={15}/>}
      </button>
      <button type="button" aria-label="移除桌面预览" onClick={()=>void close(frame.session_id)}><X size={16}/></button>
    </header>
    {problem || paused || !frame.png ?
      <p role="status">{problem || (paused?"预览已暂停":frame.error || "窗口隐藏或已最小化")}</p>
      : <img alt={frame.name+" 窗口画面"} draggable={false} src={"data:image/png;base64,"+frame.png}/>}
  </section>;
}
