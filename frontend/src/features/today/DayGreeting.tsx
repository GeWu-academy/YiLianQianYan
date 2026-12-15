import {useEffect,useState} from "react";
import {useNavigate} from "react-router-dom";
import {CalendarDays,X} from "lucide-react";
import {relayToday} from "../../surfaces/desktop/desktopPetChat";
import {openDesktopWindow} from "../../surfaces/desktop/desktopWindows";
import {day,speak,type Day} from "./day";
import "./greeting.css";

const channelName="yilian-day-notice";
export function DesktopDayTab(){
 const [visible,set]=useState(false);
 useEffect(()=>{
   const c=new BroadcastChannel(channelName);
   let timer=0;
   c.onmessage=event=>{
     if(event.data!=="today-ready")return;
     set(true);clearTimeout(timer);timer=window.setTimeout(()=>set(false),30000);
   };
   return ()=>{c.close();clearTimeout(timer);};
 },[]);
 return visible?<button className="daily-tab" data-desktop-region="" onClick={()=>{set(false);const bus=new BroadcastChannel(channelName);bus.postMessage("open");bus.close()}}><CalendarDays size={16}/>今日计划已备好</button>:null;
}

export default function DayGreeting(){
 const [card,set]=useState<Day>();
 const go=useNavigate();
 useEffect(()=>{
   let stopped=false,reading=false,seen="",timer=0;
   const channel=new BroadcastChannel(channelName);
   channel.onmessage=e=>{if(e.data==="open")void openDesktopWindow("/today");};
   const check=async()=>{
     const d=new Date(),date=d.toDateString();
     if(stopped || reading || seen===date || document.fullscreenElement || document.querySelector('[aria-modal="true"]') || location.pathname.startsWith("/setup"))return;
     reading=true;
     try{
       const snapshot=await day({action:"greet"});
       if(stopped||!snapshot.greeting)return;
       seen=date;
       const hello=(snapshot.preferences.name?snapshot.preferences.name+"，":"")+snapshot.greeting;
       if(snapshot.preferences.voice)speak(hello+"。今天的安排准备好了。");
       if(document.hidden){
         if(!relayToday())channel.postMessage("today-ready");
       }else if(location.pathname!=="/today"){
         set(snapshot);clearTimeout(timer);timer=window.setTimeout(()=>set(undefined),24000);
       }
     }catch{/* A transient unavailable server is retried on the next wake. */}
     finally{reading=false}
   };
   const first=window.setTimeout(check,2500);
   const tick=window.setInterval(check,60000);
   const hide=()=>{if(document.hidden||document.fullscreenElement)set(undefined);else void check()};
   const reset=()=>{set(undefined);void check()};
   window.addEventListener("focus",check);
   window.addEventListener("proactive:changed",reset);
   document.addEventListener("visibilitychange",hide);document.addEventListener("fullscreenchange",hide);
   window.speechSynthesis?.getVoices();
   return ()=>{stopped=true;clearTimeout(timer);clearTimeout(first);clearInterval(tick);window.removeEventListener("focus",check);window.removeEventListener("proactive:changed",reset);document.removeEventListener("visibilitychange",hide);document.removeEventListener("fullscreenchange",hide);channel.close()};
 },[]);
 if(!card)return null;
 const close=()=>set(undefined);
 return <aside className="daily-hello" role="status" data-motion={card.preferences.motion}>
   <img src="/favicon.png" alt="小涟"/><div><strong>{card.preferences.name&&card.preferences.name+"，"}{card.greeting}！</strong>
   <p>{card.message}</p><button onClick={()=>{close();go("/today")}}>看今日计划</button><button onClick={close}>稍后</button></div>
   <button aria-label="收起问候" onClick={close}><X size={15}/></button>
 </aside>;
}
