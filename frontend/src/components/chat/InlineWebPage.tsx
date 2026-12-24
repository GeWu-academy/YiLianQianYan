import {useEffect,useId,useRef,useState,type ReactNode} from "react";
import {useNavigate} from "react-router-dom";
import {currentDesktopWindowModule,openDesktopWindow} from "../../surfaces/desktop/desktopWindows";
import {ArrowLeft,ArrowRight,ArrowUpRight,Globe2,LoaderCircle,Pause,Play,RotateCw,X} from "lucide-react";
import {inlinePage,nativeBrowserAvailable,type InlineStatus,type InlineAction,type PageFrame} from "../../api/browser";
import "./inlineWebPage.css";

type Props={
  conversation:string;call:string;label:string;target:URL;play:boolean;fallback:ReactNode;
};

function pageFrame(node:HTMLElement):PageFrame|undefined{
  if(document.hidden||document.querySelector('[aria-modal="true"],[role="menu"]'))return;
  const r=node.getBoundingClientRect();
  if(r.width<90||r.height<48||r.left<0||r.top<0||r.bottom>innerHeight||r.right>innerWidth)return;
  // A native child would otherwise float over the composer or another overlay.
  // Check the straight edges, outside the card's 15px rounded corners.
  for(const x of [r.left+16,r.right-16])for(const y of [r.top+2,r.bottom-2]){
    if(!node.contains(document.elementFromPoint(x,y)))return;
  }
  return {x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)};
}

function time(seconds:number){
  return Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0");
}

export default function InlineWebPage({conversation,call,label,target,play,fallback}:Props){
  const navigate=useNavigate();
  const requestHintId=useId();
  const viewport=useRef<HTMLDivElement>(null);
  const [status,setStatus]=useState<InlineStatus>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [delayed,setDelayed]=useState(false);
  useEffect(()=>{
    setDelayed(false);
    if(status?.playback!=="waiting"&&status?.playback!=="ready")return;
    const timer=setTimeout(()=>setDelayed(true),9000);
    return ()=>clearTimeout(timer);
  },[status?.playback,call]);
  const dispatch=useRef<(action:InlineAction)=>void>();
  useEffect(()=>{
    if(!nativeBrowserAvailable())return;
    const lease=crypto.randomUUID();
    const request=(action:InlineAction,frame?:PageFrame)=>inlinePage(conversation,call,lease,action,frame);
    let active=true,disposed=false,raf=0,last="",checking=false,position=-1,advanced=0,initial=true;
    let timer:number|undefined;
    let revealUntil=performance.now()+1600;
    const stopReveal=()=>{revealUntil=0;};
    function stop(){
      disposed=true;
      clearInterval(timer);cancelAnimationFrame(raf);
      if(active)setStatus(undefined);
    }
    function apply(next:InlineStatus|null){
      if(!active||disposed)return;
      if(!next){stop();return;}
      const now=performance.now();
      if(next.playback==="active"){
        if(position>=0&&next.position!=null&&next.position>position+.01)advanced=now;
        next.playback=advanced>0&&now-advanced<1450?"playing":"waiting";
      }else if(next.playback){advanced=0;}
      if(next.position!=null)position=next.position;
      setStatus(previous=>({...previous,...next}));
    }
    async function poll(){
      if(checking||disposed)return;
      checking=true;
      try{
        const visible=!!last;
        const next=await request(visible?"status":"probe");
        if(!next || (visible && last))apply(next);
        else if(active&&!disposed&&!visible&&!last){
          // A hidden probe reports readiness, but must not reset playback.
          setStatus(old=>!old||old.pendingRequests?.join()===next.pendingRequests?.join()
            ?old:{...old,pendingRequests:next.pendingRequests});
        }
      }catch{stop();}
      finally{checking=false;}
    }
    function layout(){
      if(!active||disposed)return;
      const area=viewport.current&&pageFrame(viewport.current);
      if(!viewport.current){
        raf=requestAnimationFrame(layout);
        return;
      }
      const key=area?JSON.stringify(area):"";
      // The reply grows as the preceding live page settles into a thumbnail.
      // Keep only the new card in view during that handoff. Never chase scrolling.
      if(!area && performance.now()<revealUntil && !document.hidden){
        const card=viewport.current.parentElement;
        const list=card?.closest(".conversation-message-list");
        if(card&&list&&!document.querySelector('[aria-modal="true"],[role="menu"]')){
          const box=card.getBoundingClientRect(),clip=list.getBoundingClientRect();
          if(box.top>=clip.top && box.top<clip.bottom+100 && box.bottom>clip.bottom && box.height<=clip.height){
            list.scrollTop+=Math.ceil(box.bottom-clip.bottom)+4;
          }
        }
      }
      if(!area&&initial)apply({playback:"hidden"});
      initial=false;
      if(key!==last){
        last=key;
        if(area){
          void request("place",area).then(next=>{if(last===key)apply(next);})
            .catch(()=>{if(last===key)stop();});
        }else{
          void request("hide").catch(()=>undefined);
          apply({playback:"hidden"});
        }
      }
      raf=requestAnimationFrame(layout);
    }
    function hide(){
      if(document.hidden&&last){
        last="";
        void request("hide").catch(()=>undefined);
        apply({playback:"hidden"});
      }
    }
    dispatch.current=async(action)=>{
      if(!active||disposed)return;
      setBusy(true);setError("");
      try{
        const result=await request(action);
        if(active&&result?.expandedTab){
          const route="/browser?tab="+encodeURIComponent(result.expandedTab);
          stop();
          if(currentDesktopWindowModule())await openDesktopWindow(route);
          else navigate(route);
        }else if(active)apply(result);
      }catch(reason){
        if(active)setError(reason instanceof Error?reason.message:"暂时无法操作此网页");
      }finally{if(active)setBusy(false);}
    };
    document.addEventListener("visibilitychange",hide);
    document.addEventListener("wheel",stopReveal,{capture:true,passive:true});
    document.addEventListener("pointerdown",stopReveal,true);
    document.addEventListener("keydown",stopReveal,true);
    void request("probe").then(next=>{
      if(!active||!next)return;
      apply(next);
      raf=requestAnimationFrame(layout);
      timer=window.setInterval(poll,650);
    }).catch(stop);
    return ()=>{
      active=false;dispatch.current=undefined;
      document.removeEventListener("visibilitychange",hide);
      document.removeEventListener("wheel",stopReveal,true);
      document.removeEventListener("pointerdown",stopReveal,true);
      document.removeEventListener("keydown",stopReveal,true);
      stop();
      // The stream and the persisted reply briefly exchange ownership. An
      // old lease cannot hide the page once its successor has placed it.
      if(last)window.setTimeout(()=>void request("hide").catch(()=>undefined),240);
    };
  },[conversation,call,navigate]);
  if(!status)return <>{fallback}</>;
  const state=status.playback;
  const requests=status.pendingRequests??[];
  const first=requests[0];
  const kind=first==="permission"?"权限":first==="popup"?"弹窗":first==="download"?"下载":"网页请求";
  const hint=requests.length?`有 ${requests.length} 项网页请求待处理，展开后查看并决定是否允许。`:"";
  const playing=state==="playing";
  const hasVideo=state&&["paused","playing","ended","waiting"].includes(state);
  const describe=state==="paused"?(play&&!status.position?"尚未开始，点击播放或在原网页确认":"已暂停"):state==="ended"?"播放结束":playing?"正在播放":
    delayed&&(state==="waiting"||state==="ready")?"尚未确认播放进度，可展开检查登录、网络或站点限制":
    state==="waiting"?"正在缓冲":state==="hidden"?"滚动到完整页面后继续浏览":play&&state==="unavailable"?"未检测到可播放的视频，可展开检查登录或站点限制":"";
  const control=(action:InlineAction,name:string,icon:ReactNode,disabled=false)=>
    <button type="button" aria-label={name} title={action==="expand"&&hint?hint:name}
      aria-describedby={action==="expand"&&hint?requestHintId:undefined}
      disabled={busy||disabled} onClick={()=>dispatch.current?.(action)}>{icon}</button>;
  return <section className="wp-live" data-playback={state} aria-label="对话内网页">
    <header>
      {control("back","网页后退",<ArrowLeft size={15}/>,!status.back)}
      {control("forward","网页前进",<ArrowRight size={15}/>,!status.forward)}
      {control("reload","刷新网页",status.loading?<LoaderCircle size={15}/>:<RotateCw size={14}/>)}
      <span className="wp-address"><Globe2 size={14}/><b title={status.title||label}>{status.origin||target.origin}</b></span>
      {control("expand","展开网页",<>
        <span>{requests.length?(requests.length===1?kind:"请求")+"待确认":"展开"}</span>
        {requests.length>0&&<strong className="wp-request-count">{requests.length}</strong>}
        <ArrowUpRight size={15}/>
      </>)}
      {control("close","关闭网页",<X size={16}/>)}
    </header>
    <span className="sr-only" role="status" id={requestHintId}>{hint}</span>
    <div className="wp-viewport" ref={viewport}>
      {state==="hidden"?<button type="button" onClick={()=>viewport.current?.scrollIntoView({block:"center"})}>显示完整网页</button>:
        state==="ready"?<span role="status">正在载入网页…</span>:null}
    </div>
    {(hasVideo||play||error)&&<footer>
      {hasVideo&&control(playing||state==="waiting"?"pause":"play",playing||state==="waiting"?"暂停视频":"继续播放",
        playing||state==="waiting"?<Pause size={15}/>:<Play size={15}/>)}
      <span role="status">{error||describe}</span>
      {hasVideo&&status.position!=null&&<time>{time(status.position)}{status.duration?" / "+time(status.duration):""}</time>}
    </footer>}
  </section>;
}
