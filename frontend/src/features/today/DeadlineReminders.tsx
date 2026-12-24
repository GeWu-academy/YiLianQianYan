import {useEffect,useRef,useSyncExternalStore} from "react";
import {Bell,Plus,X} from "lucide-react";
import {Button,Input} from "../../components/ui";
import {isNativeDesktop} from "../../surfaces/desktop/desktopWindows";
import {agendaDeliveryHint,agendaSettingEvent,enabled} from "../notifications/local";
import {clock,orderedReminders,type Day,type Item} from "./day";
import "./reminders.css";

function subscribe(onChange:()=>void) {
  window.addEventListener(agendaSettingEvent,onChange);
  window.addEventListener("storage",onChange);
  return ()=>{
    window.removeEventListener(agendaSettingEvent,onChange);
    window.removeEventListener("storage",onChange);
  };
}

export function ReminderDelivery({view,editing=false}:{view:Day;editing?:boolean}){
  const optedIn=useSyncExternalStore(subscribe,()=>enabled("agenda"),()=>false);
  const hint=agendaDeliveryHint(view,isNativeDesktop(),optedIn);
  if(!hint&&!editing)return null;
  return <p className="td-reminder-help" role="status">
    {hint||"请保持客户端运行并允许 Windows 通知，静默和全屏时暂停推送。"}
  </p>;
}

export function ReminderTimes({task}:{task:Item}){
  if(!task.deadline_only||task.completed||!task.reminders?.length)return null;
  return <span className="td-reminder-times">
    <span><Bell size={13} aria-hidden="true"/> 提醒</span>
    {orderedReminders(task.reminders).map(time=><time key={time} dateTime={clock(time)}>{clock(time)}</time>)}
  </span>;
}

export function ReminderEditor({view,values,onChange,busy,duplicate}:{
  view:Day;values:string[];onChange:(times:string[])=>void;busy:boolean;duplicate:boolean;
}){
  const group=useRef<HTMLFieldSetElement>(null);
  const focus=useRef<number>();
  useEffect(()=>{
    if(focus.current==null||!group.current)return;
    const inputs=group.current.querySelectorAll("input");
    const next=inputs[Math.min(inputs.length-1,focus.current)]??group.current.querySelector("button");
    next?.focus();
    focus.current=undefined;
  },[values]);
  return <fieldset className="td-reminder-editor" ref={group} disabled={busy}>
    <legend>截止日提醒</legend>
    <div className="td-reminder-options">
      {values.map((time,i)=><div className="td-reminder-input" key={i}>
        <Input type="time" aria-label={"提醒时间 "+(i+1)} required value={time}
          onChange={event=>onChange(values.map((old,index)=>i===index?event.target.value:old))}/>
        <Button type="button" variant="ghost" size="sm" iconOnly aria-label={"移除提醒 "+(i+1)} title="移除提醒"
          onClick={()=>{focus.current=i;onChange(values.filter((_,index)=>i!==index));}}>
          <X size={15}/>
        </Button>
      </div>)}
      {values.length<8&&<Button type="button" variant="secondary" size="sm" disabled={values.includes("")}
        onClick={()=>{focus.current=values.length;onChange([...values,""]);}}><Plus size={14}/>添加提醒</Button>}
    </div>
    {duplicate&&<p>相同时间只提醒一次。</p>}
    {values.length>0&&<ReminderDelivery view={view} editing/>}
  </fieldset>;
}
