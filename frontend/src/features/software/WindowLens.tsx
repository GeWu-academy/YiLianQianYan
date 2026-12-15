import {useEffect,useRef,useState} from "react";
import {Focus,Pause,Play,ScanLine,Video} from "lucide-react";
import {Button} from "../../components/ui";
import {fetchWindowSnapshot,type SoftwareSession} from "../../api/software";
import {softwareError} from "./softwareForm";

export default function WindowLens({session,allowed,name}:{session:SoftwareSession;allowed:boolean;name:string}){
 const [frame,set]=useState<{png:string;at:number}>();
 const [live,watch]=useState(false),[pending,loading]=useState(false),[error,fail]=useState("");
 const pendingRef=useRef(false);
 const sequence=useRef(0);
 const visible=session.window.visible&&!session.window.minimized;
 const can=allowed&&visible;
 const next=async()=>{
  if(!can||pendingRef.current||document.hidden)return;
  const ticket=++sequence.current;
  loading(true);pendingRef.current=true;fail("");
  try{
    const value=await fetchWindowSnapshot(session);
    if(ticket===sequence.current)set(value);
  }catch(e){if(ticket===sequence.current){fail(softwareError(e));watch(false);set(undefined);}}
  finally{pendingRef.current=false;if(ticket===sequence.current)loading(false)}
 };
 useEffect(()=>{
  const stop=()=>{sequence.current++;watch(false);loading(false);set(undefined)};
  const hide=()=>{if(document.hidden)stop()};
  if(!can)stop();
  document.addEventListener("visibilitychange",hide);
  return ()=>{sequence.current++;document.removeEventListener("visibilitychange",hide)};
 },[can]);
 useEffect(()=>{
   if(!live||!can)return;
   void next();
   const timer=window.setInterval(()=>void next(),2500);
   return ()=>clearInterval(timer);
 },[live,can]);
 return <section className="mr-lens" aria-label="目标窗口画面">
  <div className="mr-top"><b><Video size={16}/> 目标窗口</b><small>{frame?(live?"更新中":"快照")+" · "+new Date(frame.at).toLocaleTimeString():pending?"正在获取":"未采集"}</small></div>
  {frame&&can?<img src={"data:image/png;base64,"+frame.png} alt={name+"窗口预览"}/>:<div className="mr-standby">
   <Focus size={32} strokeWidth={1.4}/><b>{!allowed?"仅显示状态":!visible?"窗口不可见":"按需查看原窗口"}</b>
   <p>{!allowed?"受当前许可或会话范围限制。":!visible?"恢复窗口后可以查看画面。":"仅采集当前窗口，切走页面后停止。"}</p>
  </div>}
  {error&&<p role="alert">{error}</p>}
  {can&&<div className="mr-top">
    <Button size="sm" disabled={pending||live} variant="secondary" onClick={()=>void next()}><ScanLine size={15}/>快照</Button>
    <Button size="sm" variant="secondary" disabled={!live&&pending} onClick={()=>{if(live){sequence.current++;loading(false)}watch(!live)}}>{live?<Pause size={15}/>:<Play size={15}/>}{live?"暂停更新":"连续预览"}</Button>
    {frame&&!live&&<button className="mr-link" onClick={()=>set(undefined)}>清除</button>}
  </div>}
 </section>
}
