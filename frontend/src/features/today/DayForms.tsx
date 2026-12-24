import {useEffect,useState} from "react";
import {Button,Input,Modal,Select} from "../../components/ui";
import {clock,minutes,estimate,category,speak,orderedReminders,reminderDraft,type Day,type Edit,type Item,type Preferences} from "./day";
import {ReminderEditor} from "./DeadlineReminders";
import {removalBlock,usePlanImpact} from "./PlanEditing";

interface Common {value:Day;busy:boolean;error:string;submit:(v:Edit)=>void;close:()=>void;}
export function ItemForm({value,busy,error,submit,close,item,fixed,initialDeadline}:Common&{item?:Item;fixed?:boolean;initialDeadline?:string}){
 const [title,setTitle]=useState(item?.title??"");
 const future=!!item && !!value.plan.upcoming?.some(t=>t.id===item.id);
 const [only,setOnly]=useState(!!item?.deadline_only || !!initialDeadline);
 const canConvert= !initialDeadline && !fixed && (!item || future || (item.deadline && !item.started && item.at==null && item.due==null && !item.after && !item.goal && !value.plan.items.some(t=>t.after===item.id)));
 const [planned,setPlanned]=useState(item&&!item.deadline_only?item.date:value.date);
 const [deadline,setDeadline]=useState(item?.deadline??(item?.deadline_only?item.date:initialDeadline)??"");
 const [reminders,setReminders]=useState(()=>orderedReminders(item?.reminders).map(clock));
 const reminder=reminderDraft(reminders);
 const [length,setLength]=useState(item?.deadline_only?"":String(item?.minutes??30));
 const [at,setAt]=useState(item?.at!=null?clock(item.at):fixed?"14:00":"");
 const [due,setDue]=useState(item?.due!=null?clock(item.due):"");
 const [after,setAfter]=useState(item?.after??"");
 const [split,setSplit]=useState(item?.split??false),[urgent,setUrgent]=useState(item?.urgent??false);
 const prediction=estimate(value.samples,title);
 const timeSlot=at!=="";
 const [automatic,setAutomatic]=useState(true);
 const draft:Edit=only?{action:item?"reschedule":"deadline",id:item?.id,title:title.trim(),deadline}:
    future?{action:"reschedule",id:item!.id,title:title.trim(),minutes:Number(length),planned,deadline}:
    {action:"save",id:item?.id,title:title.trim(),minutes:Number(length),at:minutes(at),due:minutes(due),after:after||null,split:split&&!timeSlot,urgent,deadline:item?.deadline?deadline:undefined};
 const affectsToday=only?!!item&&!future:!future||planned===value.date;
 if(only||item?.reminders?.length)draft.reminders=reminder.times;
 const otherMovable=affectsToday&&value.plan.items.some(t=>t.id!==item?.id&&!t.completed&&!t.deferred&&t.at===null);
 if(otherMovable)draft.keep_schedule=!automatic;
 const valid=!!draft.title&&(only?!!deadline&&!reminder.incomplete:Number.isInteger(draft.minutes)&&Number(length)>0&&Number(length)<=720&&(!future||!!planned&&!!deadline));
 const {preview,blocked}=usePlanImpact(value,draft,affectsToday&&valid);
 const reason=item?removalBlock(value,item):"";
 return <Modal open layout={initialDeadline?"compact":"editor"} size={initialDeadline?"md":"lg"} title={item?"调整安排":initialDeadline?"添加截止待办":"添加安排"} className="day-dialog" onClose={close} closeDisabled={busy}
   footer={<>
     {(otherMovable||preview)&&<div className="td-save-preview">
       {otherMovable&&<label className="day-check"><input type="checkbox" checked={automatic} disabled={busy}
         onChange={e=>setAutomatic(e.target.checked)}/>允许自动调整其他可移动事项</label>}
       {preview}
     </div>}
     {error && <p role="alert">{error}</p>}
     {item&&!item.goal&&<Button disabled={busy||!!reason} title={reason||undefined} variant="ghost" onClick={()=>submit({action:future?"remove_upcoming":"remove",id:item.id})}>移除</Button>}
     <Button variant="secondary" disabled={busy} onClick={close}>取消</Button>
     <Button type="submit" form="day-editor" loading={busy} disabled={!valid||blocked}>{initialDeadline?"保存待办":"保存安排"}</Button>
   </>}>
   <form id="day-editor" className="day-form" onSubmit={e=>{e.preventDefault();if(valid&&!blocked&&!busy)submit(draft);}}>
    <Input autoFocus required maxLength={500} label="要做什么" placeholder="比如，整理答辩材料" value={title} onChange={e=>setTitle(e.target.value)}/>
    {canConvert&&<label className="day-check"><input type="checkbox" checked={only} disabled={only&&reminders.length>0} onChange={e=>setOnly(e.target.checked)}/>仅记截止日，不安排时段</label>}
    {only?<><Input type="date" label="截止日" required value={deadline} onChange={e=>setDeadline(e.target.value)}/>
       <ReminderEditor view={value} values={reminders} onChange={setReminders} busy={busy} duplicate={reminder.duplicate}/>
       <p>{reminders.length?"提醒不占用计划时段。"+(canConvert?"如需安排时段，请先移除提醒。":""):
         "只记录截止日，不安排时段。"+(initialDeadline?"可在 Windows 任务栏日历旁查看。":"到期后仍可勾选完成。")}</p></>:<>
    <div className="day-pair">
      <Input type="number" min={1} max={720} required label="预计用时（分钟）" value={length} onChange={e=>setLength(e.target.value)}/>
      {future?<Input type="date" label="安排日" min={value.date} max={deadline} required value={planned} onChange={e=>setPlanned(e.target.value)}/>:
      <Input type="time" label="截止时间（可选）" value={due} onChange={e=>setDue(e.target.value)}/>}
      {item?.deadline&&<Input type="date" label="截止日" min={future?planned:undefined} required value={deadline} onChange={e=>setDeadline(e.target.value)}/>}
    </div>
    {prediction!==null && <Button variant="secondary" size="sm" onClick={()=>setLength(String(prediction))}>按最近的{category(title)}记录，采用 {prediction} 分钟</Button>}
    {!future&&<><label className="day-check"><input type="checkbox" checked={timeSlot} onChange={e=>setAt(e.target.checked?"14:00":"")}/>固定开始时间，例如会议和课程</label>
    {timeSlot?<Input label="开始时间" type="time" required value={at} onChange={e=>setAt(e.target.value)}/>:
      <label className="day-check"><input type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/>允许分段完成</label>}
    <Select label="先完成哪一项" value={after} onChange={e=>setAfter(e.target.value)} options={[{label:"无前置事项",value:""},...value.plan.items.filter(t=>t.id!==item?.id).map(t=>({label:t.title,value:t.id}))]}/>
    <label className="day-check"><input type="checkbox" checked={urgent} onChange={e=>setUrgent(e.target.checked)}/>今天优先完成</label></>}
    <p>{future?"到安排日后自动纳入当天计划，也可以提前到今天。":"固定约定保持原时段，指定截止时间时会预留 10 分钟。"}</p></>}
   </form>
 </Modal>
}

export function DaySettings({value,busy,error,submit,close}:Common){
 const [v,set]=useState<Preferences>(value.preferences);
 const [voice,setVoice]=useState(localStorage.getItem("today.voice")??"");
 const [voices,all]=useState<SpeechSynthesisVoice[]>([]);
 const [notice,notify]=useState("");
 useEffect(()=>{
   const synth=window.speechSynthesis;if(!synth)return;
   const read=()=>all(synth.getVoices().filter(v=>v.localService&&/^zh/i.test(v.lang)));
   read();synth.addEventListener("voiceschanged",read);
   return ()=>synth.removeEventListener("voiceschanged",read);
 },[]);
 function change(patch:Partial<Preferences>){set(current=>({...current,...patch}))}
 const input=(key:"start"|"lunch"|"resume"|"end"|"evening",label:string)=><Input type="time" required value={clock(v[key])} label={label} onChange={e=>{const n=minutes(e.target.value);if(n!=null)change({[key]:n})}}/>;
 return <Modal open layout="editor" size="lg" title="问候与作息" className="day-dialog" onClose={close} closeDisabled={busy}
   footer={<>{error && <p role="alert">{error}</p>}<Button variant="secondary" onClick={close} disabled={busy}>取消</Button>
   <Button form="day-prefs" type="submit" loading={busy}>保存偏好</Button></>}>
   <form className="day-form" id="day-prefs" onSubmit={e=>{e.preventDefault();localStorage.setItem("today.voice",voice);submit({action:"settings",preferences:v})}}>
    <Input label="小涟怎么称呼你" maxLength={30} value={v.name} onChange={e=>change({name:e.target.value})} placeholder="留空就直接问好"/>
    <label className="day-check"><input type="checkbox" checked={v.greeting} onChange={e=>change({greeting:e.target.checked})}/>每天首次使用时主动问候</label>
    <label className="day-check"><input type="checkbox" checked={v.motion} onChange={e=>change({motion:e.target.checked})}/>问候时挥手</label>
    <label className="day-check"><input type="checkbox" checked={v.voice} onChange={e=>change({voice:e.target.checked})}/>用本机中文语音问好，不朗读私人安排</label>
    {v.voice&&<><Select label="本机语音" value={voice} options={[{label:"自动选择",value:""},...voices.map(w=>({label:w.name,value:w.voiceURI}))]} onChange={e=>setVoice(e.target.value)}/>
      <Button variant="secondary" size="sm" onClick={()=>notify(speak((v.name?v.name+"，":"")+"早上好，今天的安排准备好了。",voice)?"已请求播放本机语音。":"暂时没有可用的本机中文语音，将使用文字问候。")}>试听问候</Button><p role="status">{notice||(!voices.length?"暂无本机中文语音，可使用文字问候。":"")}</p></>}
    <p>{!value.enabled?"先在「动态」中开启主动助手和主动交流。":"需要开启「主动交流」。"}每天 06:00 至 22:00 之间问候一次，遵循安静时段与系统演示状态。</p>
    <div className="day-pair">{input("start","开始工作")}{input("lunch","午休开始")}{input("resume","下午开始")}{input("end","结束工作")}{input("evening","切换到晚间回顾")}</div>
   </form>
 </Modal>
}
