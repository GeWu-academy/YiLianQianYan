import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {AppWindow, ChevronLeft, Layers, Minus, Pin, PinOff, X} from "lucide-react";
import {invoke} from "@tauri-apps/api/core";
import {appearanceStyle,defaultAppearance,parseAppearance,type Appearance} from "./desktopAppearance";
import "./stage.css";

const pref="yilian.windows.stage";
type Task={id:string; title:string; app:string; minimized:boolean; icon?:string};
const surface=(action:string,args:Record<string,unknown>={})=>invoke<string[]>("stage_surface",{action,...args});

const stageStyle="yilian.windows.stage.style";

export function useWindowsStage(visible:boolean,notice:(message:string)=>void,style:Appearance,liquid:boolean) {
  const {mode,motion,strength,radius}=style;
  useEffect(()=>{
    if(!window.__TAURI_INTERNALS__)return;
    const channel=new BroadcastChannel(stageStyle);
    const send=()=>channel.postMessage({mode,motion,strength,radius,material:liquid?"liquid":"frosted"});
    channel.onmessage=event=>{if(event.data==="ready")send();};
    send();
    return ()=>channel.close();
  },[mode,motion,strength,radius,liquid]);
  const resumed=useRef(false);
  useEffect(()=>{
    if(!visible || resumed.current)return;
    resumed.current=true;
    if(localStorage.getItem(pref)==="on")void surface(localStorage.getItem(pref+".pinned")==="false"?"resume":"open").catch(e=>notice(String(e)));
  },[visible,notice]);
  return {open:()=>void surface("open").then(()=>localStorage.setItem(pref,"on")).catch(e=>notice(String(e)))};
}

// Use the shell's front-to-back order. Custom groups contain only explicitly selected windows.
export function stageGroups(tasks:Task[],group:string[]) {
  const groups=new Map<string,Task[]>();
  for(const task of tasks){
    const key=group.includes(task.id)?"group":task.minimized?"min:"+task.id:"app:"+task.app.toLowerCase();
    const list=groups.get(key)??[];
    list.push(task);groups.set(key,list);
  }
  return [...groups.entries()];
}

export default function WindowsStage(){
  const [appearance,change]=useState(defaultAppearance);
  useEffect(()=>{
    const channel=new BroadcastChannel(stageStyle);
    channel.onmessage=event=>{
      if(event.data?.mode)change(parseAppearance(JSON.stringify(event.data)));
    };
    channel.postMessage("ready");
    return ()=>channel.close();
  },[]);
  const material={"data-material":appearance.material??"liquid","data-motion":appearance.motion,style:appearanceStyle(appearance)};
  const [open,setOpen]=useState(()=>location.search.includes("open=1"));
  const [pinned,pin]=useState(()=>localStorage.getItem(pref+".pinned")!=="false");
  const [tasks,setTasks]=useState<Task[]>([]);
  const [group,setGroup]=useState<string[]>([]);
  const [chosen,choose]=useState<Record<string,string>>({});
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  const [pending,setPending]=useState(false);
  const [activePreview,setPreview]=useState<string[]>([]);
  const pane=useRef<HTMLDivElement>(null);
  const timer=useRef<number>();
  const groups=stageGroups(tasks,group);
  const key=groups.map(([id,rows])=>(rows.find(t=>t.id===chosen[id])??rows[0]).id).join("|");
  function stay(){clearTimeout(timer.current);}
  function leave(){stay();if(!pinned && !pending)timer.current=window.setTimeout(()=>setOpen(false),650);}
  useEffect(()=>{
    const expand=()=>{stay();setOpen(true);};
    const esc=(e:KeyboardEvent)=>{if(e.key==="Escape")setOpen(false);};
    window.addEventListener("stage-open",expand);window.addEventListener("keydown",esc);
    return ()=>{stay();window.removeEventListener("stage-open",expand);window.removeEventListener("keydown",esc);};
  },[]);
  useEffect(()=>{
    let alive=true;
    if(!open){setTasks([]);setReady(false);setPreview([]);setError("");return;}
    const read=async()=>{
      try{
        const list=await invoke<Task[]>("desktop_stage");
        if(alive){setTasks(list);setReady(true);setGroup(previous=>previous.filter(id=>list.some(t=>t.id===id)));}
      }catch(e){if(alive)setError(String(e));}
    };
    void read();
    const interval=setInterval(read,3500);
    return ()=>{alive=false;clearInterval(interval);};
  },[open]);
  useLayoutEffect(()=>{
    let frame=0,alive=true;
    const list=pane.current;
    const paint=()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        if(!alive||!open||!list)return;
        const bounds=list.getBoundingClientRect();
        const slots=Array.from(list.querySelectorAll<HTMLElement>("[data-window-preview]")).flatMap(el=>{
          const rect=el.getBoundingClientRect();
          return rect.top>=bounds.top-1 && rect.bottom<=bounds.bottom+1?
            [{id:el.dataset.windowPreview,x:rect.x,y:rect.y,w:rect.width,h:rect.height}]:[];
        });
        void surface("previews",{slots}).then(ids=>{if(alive)setPreview(ids);}).catch(()=>{if(alive)setPreview([]);});
      });
    };
    void surface(open?"expand":"fold",{count:groups.length}).then(paint).catch(e=>setError(String(e)));
    list?.addEventListener("scroll",paint);window.addEventListener("resize",paint);
    return ()=>{alive=false;cancelAnimationFrame(frame);list?.removeEventListener("scroll",paint);window.removeEventListener("resize",paint);};
  },[key,open,groups.length,error]);
  function toggleMember(id:string){
    setGroup(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);
  }
  async function activate(row:Task,others:Task[]=[],minimize=false){
    if(pending)return;
    stay();setPending(true);setError("");
    try{
      for(const target of [...others.filter(t=>t.id!==row.id).reverse(),row]){
        await invoke("desktop_stage",{target:target.id,minimize});
      }
      if(!minimize&&!pinned)setOpen(false);
      else setTasks(await invoke<Task[]>("desktop_stage"));
    }catch(e){setError(String(e));}
    finally{setPending(false);}
  }
  if(!open)return <button {...material} className="mac-edge" aria-label="展开 Windows 台前调度" title="台前调度"
    onPointerEnter={()=>{stay();timer.current=window.setTimeout(()=>setOpen(true),180);}} onPointerLeave={stay} onClick={()=>setOpen(true)}/>;
  return <aside {...material} className="mac-rail" aria-label="Windows 台前调度" onMouseEnter={stay} onMouseLeave={leave}>
    <header><button title="收起到桌面边缘" aria-label="收起到桌面边缘" onClick={()=>setOpen(false)}><ChevronLeft size={18}/></button>
      <button aria-label="固定台前调度" aria-pressed={pinned} title={pinned?"取消固定":"固定在左侧"} onClick={()=>{pin(!pinned);localStorage.setItem(pref+".pinned",String(!pinned));}}>{pinned?<PinOff size={15}/>:<Pin size={15}/>}</button>
      <button title="关闭桌面入口" aria-label="关闭桌面入口" onClick={()=>{localStorage.removeItem(pref);void surface("close");}}><X size={16}/></button>
    </header>
    {error && <p role="alert">{error}</p>}
    <div ref={pane} className="mac-windows">
      {!groups.length && <p>{ready?"当前桌面暂无其他窗口":"正在读取窗口…"}</p>}
      {groups.map(([id,rows])=>{
        const index=Math.max(0,rows.findIndex(item=>item.id===chosen[id]));
        const row=rows[index];
        const bundled=id==="group";
        return <div className="mac-stack" data-stack={rows.length>1} data-minimized={row.minimized} key={id}>
          <button className="mac-window" title={row.title+(row.minimized?" · 已最小化":"")+" · Shift 单击加入或移出组合"} aria-label={"切换到 "+row.title} aria-description={row.minimized?"已最小化":undefined} disabled={pending}
            onClick={e=>{if(e.shiftKey){toggleMember(row.id);return;}void activate(row,bundled?rows:[]);}}>
            <span className="mac-shot" data-window-preview={row.id} data-dwm={activePreview.includes(row.id)}>
              {row.icon?<img width="42" height="42" src={row.icon} alt=""/>:<AppWindow size={28}/> }
            </span>
            {row.minimized&&<span className="mac-minimized" title="已最小化" aria-hidden="true"><Minus size={13}/></span>}
            <span className="mac-caption">{row.icon?<img width="20" height="20" src={row.icon} alt=""/>:<AppWindow size={15}/>}<b>{bundled?"组合 · ":""}{row.title}</b></span>
          </button>
          <button className="mac-bundle" title={bundled?"移出组合":"加入组合"} aria-label={bundled?"移出组合":"加入组合"} aria-pressed={bundled} onClick={()=>toggleMember(row.id)}><Layers size={13}/></button>
          {!row.minimized && <button className="mac-min" disabled={pending} title="最小化" aria-label={"最小化 "+row.title} onClick={()=>void activate(row,[],true)}><Minus size={14}/></button>}
          {rows.length>1 && <button className="mac-next" title="下一个窗口" aria-label={"下一个窗口 "+row.app} onClick={()=>choose(old=>({...old,[id]:rows[(index+1)%rows.length].id}))}>{index+1}/{rows.length}</button>}
        </div>;
      })}
    </div>
    <footer>{group.length?"点击组合一起切换":"Shift 单击组合窗口"}</footer>
  </aside>;
}
