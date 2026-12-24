import DailyContext from "./DailyContext";
import {useCallback,useEffect,useRef,useState} from "react";
import {useNavigate,useSearchParams} from "react-router-dom";
import DeadlineBadge from "./DeadlineBadge";
import {ReminderDelivery,ReminderTimes} from "./DeadlineReminders";
import {TaskbarSetting} from "../../surfaces/desktop/TaskbarSetting";
import {dateLabel,moveDay} from "./deadline";
import "./linkedAgenda.css";
import {ArrowUpRight, BookOpenCheck, Check, Circle, Clock3, Coffee, FlaskConical, LockKeyhole, Moon, Plus, Sparkles, Sun, Undo2} from "lucide-react";
import PageShell from "../../components/layout/PageShell";
import {Button,ConfirmDialog,ErrorState,Spinner} from "../../components/ui";
import {PlanActions} from "./PlanEditing";
import {dayGreeting,dayProgress,clock,differences,type Day,type Edit,type Item,type Slot} from "./day";
import {useDayPlan} from "./useDayPlan";
import DayProgress from "./DayProgress";
import WeekChart from "./WeekChart";
import {DaySettings,ItemForm} from "./DayForms";
import "./today.css";

type Panel="settings"|"new"|"meeting"|{addDeadline:string}|Item;
type Tab="agenda"|"research"|"history";
const tabs=[["agenda","安排",Sun],["research","小涟在研究",FlaskConical],["history","回顾",BookOpenCheck]] as const;
const nowMinutes=()=>new Date().getHours()*60+new Date().getMinutes();
const goalPath=(id:string)=>"/proactive?goal="+encodeURIComponent(id);

function ElapsedTime({started}:{started:number}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return <span role="timer" className="td-elapsed">
    <Clock3 size={14}/> 已用时 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
  </span>;
}

function OriginLink({task}:{task:Item}){
 const go=useNavigate();
 const origin=task.chat;
 if(!origin)return null;
 return <button title="定位对话原文" aria-label={"回到原消息 "+task.title} type="button"
   onClick={()=>go("/chat/"+encodeURIComponent(origin.conversation_id)+"?message="+encodeURIComponent(origin.message_id))}>原文<ArrowUpRight size={13}/></button>;
}
function TaskRow({task,slot,view,busy,edit,submit}:{task:Item;slot?:Slot;view:Day;busy:boolean;edit:()=>void;submit:(input:Edit)=>void}){
 const go=useNavigate();
 const parent=view.plan.items.find(t=>t.id===task.after);
 const part=view.agenda.filter(s=>s.id===task.id);
 const time=task.completed?"完成":task.deferred?"明天":slot?.start==null?"待排":clock(slot.start);
 const send=(action:string)=>submit({action,id:task.id});
 return <div className="td-row" tabIndex={-1} data-plan-id={task.id} data-done={!!task.completed} data-issue={!!slot?.issue}>
  <time>{time}{!task.deadline_only&&<small>{!task.completed&&slot?.end!=null?"至 "+clock(slot.end):task.actual?task.actual+" 分钟":task.minutes+" 分钟"}</small>}</time>
  <button type="button" className="td-tick" aria-label={task.completed?"已完成 "+task.title:"确认完成 "+task.title} title={task.completed?"已完成":"我确认这项工作已完成"} disabled={busy||!!task.completed} onClick={()=>send("finish")}>{task.completed?<Check size={18}/>:<Circle size={18}/>}</button>
  <button type="button" className="td-name" disabled={!!task.completed||busy} onClick={edit} title={task.title}>
    <b>{task.at!==null&&<LockKeyhole size={13}/>} {task.title}</b>
    <small>{!task.completed&&task.started!=null&&<ElapsedTime started={task.started}/>}
      {slot?.issue??(task.completed?(task.actual?"已计时 "+task.actual+" 分钟":"由你确认完成"):task.due!==null?clock(task.due)+" 前完成":task.date!==view.date?"上次未完成 · "+task.date:task.source)}
      {task.deadline&&!task.completed&&" · "+dateLabel(task.deadline,view.date)+(task.before?" 前":" 截止")}
      {part.length>1&&" · 分段 "+(part.indexOf(slot!)+1)+"/"+part.length}
      {parent&&" · 先完成「"+parent.title+"」"}</small>
  </button>
  <div className="td-actions">
    <OriginLink task={task}/>
    {task.goal&&<button title="查看跟进目标" aria-label={"查看目标 "+task.title} onClick={()=>go(goalPath(task.goal!))}><ArrowUpRight size={16}/></button>}
    {!task.completed&&!task.deferred&&!task.started&&<button disabled={busy} onClick={()=>send("start")} aria-label={"开始计时 "+task.title} title="开始计时"><Clock3 size={15}/></button>}
    {!task.completed&&task.at===null&&<button disabled={busy} onClick={()=>send("defer")}>{task.deferred?"今天做":"明天做"}</button>}
    <PlanActions task={task} view={view} busy={busy} edit={edit} submit={submit}/>
  </div>
 </div>
}
function Upcoming({view,busy,open,submit}:{view:Day;busy:boolean;open:(task:Item)=>void;submit:(input:Edit)=>void}){
 const [selection,select]=useState<string[]>();
 const pending=view.plan.upcoming??[];
 const dates=pending.filter(item=>item.deadline_only);
 const scheduled=pending.filter(item=>!item.deadline_only);
 const chosen=scheduled.filter(t=>selection?.includes(t.id)).map(t=>t.id);
 return <>
  {!!dates.length&&<section className="td-future" aria-label="截止待办">
    <div className="td-head"><h3>截止待办 · {dates.length} 项</h3><small>按截止日排序</small></div>
    {dates.some(item=>item.reminders?.length&&!item.completed)&&<ReminderDelivery view={view}/>}
    {dates.map(item=>{
      return <div key={item.id} className="td-future-row td-due" data-plan-id={item.id} tabIndex={-1}>
        <button className="td-tick" type="button" disabled={busy} aria-label={"确认完成 "+item.title}
          onClick={()=>submit({action:"finish",id:item.id})}><Circle size={18}/></button>
        <button className="td-name" disabled={busy} onClick={()=>open(item)} title="修改截止日或另排时间">
          <b>{item.title}</b><small><time dateTime={item.date}>{dateLabel(item.date,view.date)}{item.before?" 前":" 截止"}</time></small>
          <ReminderTimes task={item}/>
        </button>
        <DeadlineBadge date={item.date} today={view.date}/>
        <div className="td-actions"><OriginLink task={item}/>
          <PlanActions task={item} view={view} busy={busy} edit={()=>open(item)} submit={submit} future/>
        </div>
      </div>
    })}
  </section>}
  {!!scheduled.length&&<section className="td-future" aria-label="后续安排">
    <div className="td-head"><h3>后续安排 · {scheduled.length} 项</h3>
      {!selection?<button type="button" disabled={busy} onClick={()=>select(scheduled.map(t=>t.id))}>改为仅截止</button>:
       <button type="button" disabled={busy} onClick={()=>select(undefined)}>取消</button>}
    </div>
    {selection&&<div className="td-convert">
      <span>移除所选事项的安排日和预计用时，保留截止日与原文。</span>
      <button disabled={busy||!chosen.length} onClick={()=>submit({action:"deadlines_only",ids:chosen})}>确认转换 {chosen.length} 项</button>
    </div>}
    {scheduled.map(item=><div key={item.id} className="td-future-row" data-plan-id={item.id} tabIndex={-1}>
      <time dateTime={item.date}>{item.date.slice(5).replace("-","/")}<small>{item.minutes} 分钟</small></time>
      <button type="button" className="td-name" disabled={busy} onClick={()=>open(item)} title="调整日期和用时">
        <b>{item.title}</b>
        <small>{item.deadline && dateLabel(item.deadline,view.date)+(item.before?" 前":" 截止")}</small>
      </button>
      <div className="td-actions">
        {!selection&&item.deadline&&<DeadlineBadge compact date={item.deadline} today={view.date}/>}
        {selection?<input type="checkbox" aria-label={"转换 "+item.title} checked={chosen.includes(item.id)} disabled={busy}
           onChange={e=>select(e.target.checked?[...chosen,item.id]:chosen.filter(id=>id!==item.id))}/>:
        <><OriginLink task={item}/>
        <button type="button" disabled={busy} aria-label={"今天做 "+item.title} onClick={()=>submit({
          action:"reschedule",id:item.id,title:item.title,minutes:item.minutes,deadline:item.deadline,planned:view.date,keep_schedule:true
        })}>今天做</button>
        <PlanActions task={item} view={view} busy={busy} edit={()=>open(item)} submit={submit} future/></>}
      </div>
    </div>)}
  </section>}
 </>
}
export default function TodayPage(){
 const go=useNavigate();
 const [params,setParams]=useSearchParams();
 const linked=params.get("item");
 const showAgenda=params.get("view")==="agenda";
 const focus=useRef<HTMLDivElement>(null);
 const [tab,choose]=useState<Tab>();
 useEffect(()=>{if(linked||showAgenda)choose("agenda");},[linked,showAgenda]);
 const [panel,open]=useState<Panel>();
 const [removal,setRemoval]=useState<{input:Edit;task:Item}>();
 const addDeadline=params.get("addDeadline");
 useEffect(()=>{
   if(!addDeadline)return;
   if(/^\d{4}-\d{2}-\d{2}$/.test(addDeadline)&&Number.isFinite(Date.parse(addDeadline))&&moveDay(addDeadline,0)===addDeadline){
     choose("agenda");
     open({addDeadline});
   }
   const clean=new URLSearchParams(params);
   clean.delete("addDeadline");
   setParams(clean,{replace:true});
 },[addDeadline,params,setParams]);
 const [diff,changed]=useState<string[]>([]);
 const onSwitch=useCallback(()=>{
   open(undefined);
   setRemoval(undefined);
   changed([]);
   choose(undefined);
 },[]);
 const {view:v,goals:work,busy,error,clearError,read,save}=useDayPlan({includeGoals:true,editing:!!panel||!!removal,onSwitch});
 const close=()=>{if(!busy){open(undefined);clearError();void read()}};
 const submit=async(input:Edit,confirmed=false)=>{
  if(!v)return;
  if(!confirmed&&(input.action==="remove"||input.action==="remove_upcoming")){
    const task=[...v.plan.items,...v.plan.upcoming??[]].find(t=>t.id===input.id);
    if(task){clearError();setRemoval({input:{...input,keep_schedule:true},task});}
    return;
  }
  const next=await save(input);
  if(!next)return;
  setRemoval(undefined);
  changed(differences(v,next));
  open(undefined);
  if(input.action==="settings")window.dispatchEvent(new Event("proactive:changed"));
  if(input.action==="save"||input.action==="reschedule"||input.action==="deadline")choose("agenda");
 };
 const active=tab??(v&&!v.plan.upcoming?.length&&nowMinutes()>=v.preferences.evening?"history":"agenda");
 const progress=v&&dayProgress(v);
 const target=linked && v && [...v.plan.items,...(v.plan.upcoming??[])].find(item=>item.id===linked);
 const targetDate=target ? target.date+"-"+!!target.deadline_only+"-"+!!target.completed : undefined;
 useEffect(()=>{
   if(!linked || !targetDate || active!=="agenda" || !focus.current)return;
   const item=Array.from(focus.current.querySelectorAll<HTMLElement>("[data-plan-id]")).find(el=>el.dataset.planId===linked);
   if(item){
     item.focus({preventScroll:true});
     item.scrollIntoView({block:"nearest",behavior:"instant"});
   }
 },[linked,active,targetDate]);
 const mine=work?.goals.filter(g=>g.automation_id&&g.status!=="done"&&g.status!=="stopped")??[];
 const props=v&&{value:v,busy,error,close,submit};
 const month=v?.history??[];
 const count=(n:number)=>month.filter(m=>v&&Date.parse(v.date)-Date.parse(m.date)<n*86400000).reduce((sum,d)=>sum+d.done,0);
 return <PageShell title="今日计划" className="td-page" variant="workspace" actions={<>
    <Button size="sm" variant="secondary" disabled={!v||busy} onClick={()=>open("settings")}>问候与作息</Button>
    <Button size="sm" disabled={!v||busy} onClick={()=>open("new")}><Plus size={15}/>添加安排</Button>
  </>}>
   {!v||!progress?error?<ErrorState title="读取计划失败" description={error} onRetry={()=>void read()}/>:<Spinner/>:
   <div className="td-wrap">
    <div className="td-hero" data-evening={active==="history"}>
     <div className="td-hello"><small>{new Date(v.date+"T12:00").toLocaleDateString("zh-CN",{month:"long",day:"numeric",weekday:"long"})}
      {progress.total>0&&"　·　完成 "+progress.done.length+" / "+progress.total}
      {progress.deferred.length>0&&"　·　已推迟 "+progress.deferred.length+" 项"}</small>
      <h2>{v.preferences.name&&v.preferences.name+"，"}{dayGreeting(new Date().getHours())}！</h2>
      <p>{active==="history"&&progress.total?(progress.pending.length?"还有 "+progress.pending.length+" 项待核对。":"今天的安排都核对过了。"):v.message}</p>
     </div>
     <DayProgress done={progress.done.length} total={progress.total}/>
    </div>
    <div className="td-tools">
      <div>{tabs.map(([id,label,Icon])=><button key={id} aria-pressed={id===active} onClick={()=>choose(id)}><Icon size={15}/>{label}</button>)}</div>
      {active==="agenda"&&<div>
       <button title="撤销最近一次安排调整" disabled={!v.undo||busy} onClick={()=>submit({action:"undo"})}><Undo2 size={14}/>撤销</button>
       <button aria-pressed={v.plan.light} disabled={busy} onClick={()=>submit({action:"light"})}><Coffee size={14}/>{v.plan.light?"恢复节奏":"轻松一点"}</button>
      </div>}
    </div>
    {error&&!panel&&<p role="alert">{error} <button onClick={()=>void read()}>刷新</button></p>}
    <div className="td-body" key={active} ref={focus}>
     {active==="agenda"&&<div className="td-grid">
       <section className="td-list"><div className="td-head"><h3>今天的安排</h3><button disabled={busy} onClick={()=>open("meeting")}>＋ 临时会议</button></div>
        {v.agenda.map((slot,i)=>{
          const item=v.plan.items.find(t=>t.id===slot.id);
          return item&&<TaskRow key={item.id+"-"+i} task={item} view={v} slot={slot} busy={busy} edit={()=>open(item)} submit={submit}/>
        })}
        {linked&&!target&&<p role="status">这项安排已移除或已归档。</p>}
        {!v.plan.items.length&&!!v.plan.upcoming?.length&&<p>今天没有排定时段。</p>}
        {!v.plan.items.length&&!v.plan.upcoming?.length&&<div className="td-empty"><Sun size={29}/><h3>先从一件重要的事开始</h3><p>添加一个任务或约定，小涟会按可用时间安排。</p>
          <Button size="sm" onClick={()=>open("new")}>安排第一件事</Button></div>}
        <Upcoming key={v.revision} view={v} busy={busy} open={open} submit={submit}/>
        {progress.done.length>0&&<h3 className="td-done-label">已完成 · {progress.done.length}</h3>}
        {progress.done.map(item=><TaskRow key={item.id} task={item} busy={busy} view={v} submit={submit} edit={()=>{}}/>)}
       </section>
       <aside className="td-side">
        <TaskbarSetting/>
        <h3><Sparkles size={17}/> 小涟的建议</h3><p>{v.advice}</p>
        <label>上午可用时间<select aria-label="上午可用时间" value={v.plan.morning??0} disabled={busy} onChange={e=>submit({action:"morning",minutes:Number(e.target.value)})}>
          <option value={0}>按作息</option>{[30,60,90,120].map(m=><option key={m} value={m}>{m} 分钟</option>)}
        </select></label>
        <button className="td-link" onClick={()=>submit({action:"replan"})} disabled={busy}>从现在重新安排</button>
        {diff.length>0&&<div className="td-diff" role="status">{diff.map(t=><p key={t}>{t}</p>)}</div>}
        <details><summary>安排依据</summary><p>{v.reason}</p><p>勾选表示你已确认本次事项完成，不会自动发送、提交或结束原目标。点击标题可以修改用时和前置要求。</p></details>
        <h3 className="td-own">小涟的工作</h3>
        {mine.map(g=><button key={g.id} className="td-link" onClick={()=>go(goalPath(g.id))}>{g.title} · 查看委托</button>)}
        <p>{!v.enabled?(v.paused?"主动跟进已暂停。":"开启主动助手后，自动带入需要你关注的目标。"):mine.length?"委托执行情况以实际运行报告为准。":"还没有项目委托，在动态里选一件事交给小涟。"}</p>
        <Button variant="secondary" size="sm" onClick={()=>go("/proactive")}>{v.enabled?"交给小涟":"去动态设置"}</Button>
       </aside>
     </div>}
     {active==="research"&&<section className="td-list">
       <h3><FlaskConical size={17}/> 研究笔记</h3>
       <p>小涟根据已开启的兴趣和研究目标，在复盘时查找本地共享资料。不会自动访问网络。</p>
       {!v.studies.length&&<div className="td-empty"><h3>还没有研究笔记</h3><p>在动态中交给小涟一个研究问题，点击「立即复盘」，或等电脑空闲。</p><Button size="sm" onClick={()=>go("/proactive")}>打开动态</Button></div>}
       {v.studies.map(s=><div key={s.goal} className="td-study"><h3>{s.topic}</h3><small>{new Date(s.at).toLocaleString("zh-CN")}</small><p>{s.conclusion}</p>
         {s.sources.map(line=><blockquote key={line}>{line}</blockquote>)}
         <p>下一步 · {s.verify}</p><button className="td-link" onClick={()=>go(goalPath(s.goal))}>查看依据与复盘 →</button>
       </div>)}
      </section>}
     {active==="history"&&<div className="td-grid"><section className="td-list">
       <h3>今天的结果</h3>{!v.plan.items.length&&<p>今天还没有安排。</p>}
       {v.plan.items.map(item=><TaskRow key={item.id} task={item} slot={v.agenda.find(s=>s.id===item.id)} view={v} busy={busy} edit={()=>open(item)} submit={submit}/>)}
       <WeekChart key={v.date} view={v}/>
      </section><aside className="td-side">
       <h3><Moon size={17}/> 近期节奏</h3>
       <p>近 7 天完成 {count(7)} 项，近 30 天完成 {count(30)} 项。</p>
       <p>完成两次同类计时后，新任务可以采用历史用时建议。</p>
       {Object.entries(v.samples).map(([type,list])=><p key={type}>{type} · 最近 {list.length} 次计时</p>)}
       {Object.keys(v.samples).length>0&&<button className="td-link" onClick={()=>submit({action:"forget"})}>清除用时偏好</button>}
       <Button variant="secondary" size="sm" onClick={()=>go("/proactive")}>查看动态</Button>
      </aside></div>}
     <DailyContext date={v.date}/>
    </div>
   </div>}
   {props&&panel&&(panel==="settings"?<DaySettings {...props}/>:<ItemForm {...props} fixed={panel==="meeting"} item={typeof panel==="object"&&"id" in panel?panel:undefined} initialDeadline={typeof panel==="object"&&"addDeadline" in panel?panel.addDeadline:undefined}/>)}
   {removal&&<ConfirmDialog open title="移除这项安排？" tone="danger" confirmLabel="确认移除" loading={busy}
     description={"将从计划中移除「"+removal.task.title+"」。"+(removal.task.started?"计时将停止。":"")+
       (removal.task.chat?"原对话会保留。":"")+"其他事项不改期，下一次修改前可撤销。"}
     onCancel={()=>{clearError();setRemoval(undefined);}} onConfirm={()=>submit(removal.input,true)}>
     {error&&<p role="alert">{error}</p>}
   </ConfirmDialog>}
 </PageShell>
}
