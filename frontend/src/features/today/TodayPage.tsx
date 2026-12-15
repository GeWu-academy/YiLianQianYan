import DailyContext from "./DailyContext";
import {useCallback,useEffect,useRef,useState} from "react";
import {useNavigate} from "react-router-dom";
import {ArrowUpRight, BookOpenCheck, Check, Circle, Clock3, Coffee, FlaskConical, LockKeyhole, Moon, Plus, Sparkles, Sun, Undo2} from "lucide-react";
import PageShell from "../../components/layout/PageShell";
import {Button,ErrorState,Spinner} from "../../components/ui";
import {day,dayGreeting,clock,differences,type Day,type Edit,type Item,type Slot} from "./day";
import {getProactive,type Snapshot} from "../../api/proactive";
import {DaySettings,ItemForm} from "./DayForms";
import "./today.css";

type Panel="settings"|"new"|"meeting"|Item;
type Tab="agenda"|"research"|"history";
const tabs=[["agenda","安排",Sun],["research","小涟在研究",FlaskConical],["history","回顾",BookOpenCheck]] as const;
const nowMinutes=()=>new Date().getHours()*60+new Date().getMinutes();
const goalPath=(id:string)=>"/proactive?goal="+encodeURIComponent(id);
function TaskRow({task,slot,view,busy,edit,submit}:{task:Item;slot?:Slot;view:Day;busy:boolean;edit:()=>void;submit:(input:Edit)=>void}){
 const go=useNavigate();
 const parent=view.plan.items.find(t=>t.id===task.after);
 const part=view.agenda.filter(s=>s.id===task.id);
 const time=task.completed?"完成":slot?.start==null?"待排":clock(slot.start);
 const send=(action:string)=>submit({action,id:task.id});
 return <div className="td-row" data-done={!!task.completed} data-issue={!!slot?.issue}>
  <time>{time}<small>{!task.completed&&slot?.end!=null?"至 "+clock(slot.end):task.actual?task.actual+" 分钟":task.minutes+" 分钟"}</small></time>
  <button type="button" className="td-tick" aria-label={task.completed?"已完成 "+task.title:"确认完成 "+task.title} title={task.completed?"已完成":"我确认这项工作已完成"} disabled={busy||!!task.completed} onClick={()=>send("finish")}>{task.completed?<Check size={18}/>:<Circle size={18}/>}</button>
  <button type="button" className="td-name" disabled={!!task.completed||busy} onClick={edit} title={task.title}>
    <b>{task.at!==null&&<LockKeyhole size={13}/>} {task.title}</b>
    <small>{slot?.issue??(task.completed?"由你确认完成":task.started?"正在计时":task.due!==null?clock(task.due)+" 前完成":task.date!==view.date?"上次未完成 · "+task.date:task.source)}
      {part.length>1&&" · 分段 "+(part.indexOf(slot!)+1)+"/"+part.length}
      {parent&&" · 先完成「"+parent.title+"」"}</small>
  </button>
  <div className="td-actions">
    {task.goal&&<button title="查看跟进目标" aria-label={"查看目标 "+task.title} onClick={()=>go(goalPath(task.goal!))}><ArrowUpRight size={16}/></button>}
    {!task.completed&&!task.deferred&&!task.started&&<button disabled={busy} onClick={()=>send("start")} aria-label={"开始计时 "+task.title} title="开始计时"><Clock3 size={15}/></button>}
    {!task.completed&&task.at===null&&<button disabled={busy} onClick={()=>send("defer")}>{task.deferred?"今天做":"明天做"}</button>}
  </div>
 </div>
}
export default function TodayPage(){
 const go=useNavigate();
 const [v,set]=useState<Day>();
 const [work,update]=useState<Snapshot>();
 const [tab,choose]=useState<Tab>();
 const [busy,lock]=useState(false),[panel,open]=useState<Panel>();
 const [error,fail]=useState(""),[diff,changed]=useState<string[]>([]);
 const sequence=useRef(0),sending=useRef(false);
 const read=useCallback(async()=>{
   if(sending.current)return;
   const token=++sequence.current;
   try{
     const [value,goals]=await Promise.all([day(),getProactive()]);
     if(sequence.current===token){set(value);update(goals);fail("");}
   }catch(e){if(sequence.current===token)fail(String(e instanceof Error?e.message:e))}
 },[]);
 useEffect(()=>{
   void read();
   const refresh=()=>{if(!document.hidden&&!panel)void read()};
   const interval=window.setInterval(refresh,60000);
   window.addEventListener("focus",refresh);
   return ()=>{++sequence.current;clearInterval(interval);window.removeEventListener("focus",refresh)};
 },[read,panel]);
 const close=()=>{if(!sending.current){open(undefined);fail("")}};
 const submit=async(input:Edit)=>{
  if(!v||sending.current)return;
  ++sequence.current;sending.current=true;lock(true);fail("");
  try{
    const next=await day({...input,revision:v.revision});
    changed(differences(v,next));set(next);open(undefined);
    if(input.action==="settings")window.dispatchEvent(new Event("proactive:changed"));
  }catch(e){fail(e instanceof Error?e.message:String(e))}
  finally{sending.current=false;lock(false)}
 };
 const active=tab??(v&&nowMinutes()>=v.preferences.evening?"history":"agenda");
 const done=v?.plan.items.filter(t=>t.completed)??[];
 const pending=v?.plan.items.filter(t=>!t.completed)??[];
 const mine=work?.goals.filter(g=>g.automation_id&&g.status!=="done"&&g.status!=="stopped")??[];
 const props=v&&{value:v,busy,error,close,submit};
 const month=v?.history??[];
 const count=(n:number)=>month.filter(m=>v&&Date.parse(v.date)-Date.parse(m.date)<n*86400000).reduce((sum,d)=>sum+d.done,0);
 return <PageShell title="今日计划" className="td-page" variant="workspace" actions={<>
    <Button size="sm" variant="secondary" disabled={!v||busy} onClick={()=>open("settings")}>问候与作息</Button>
    <Button size="sm" disabled={!v||busy} onClick={()=>open("new")}><Plus size={15}/>添加安排</Button>
  </>}>
   {!v?error?<ErrorState title="读取计划失败" description={error} onRetry={()=>void read()}/>:<Spinner/>:
   <div className="td-wrap">
    <div className="td-hero" data-evening={active==="history"}>
     <div><small>{new Date(v.date+"T12:00").toLocaleDateString("zh-CN",{month:"long",day:"numeric",weekday:"long"})}　 ·　完成 {done.length} / {v.plan.items.length}</small>
      <h2>{v.preferences.name&&v.preferences.name+"，"}{dayGreeting(new Date().getHours())}！</h2>
      <p>{active==="history"?(pending.length?"还有 "+pending.length+" 项待核对，没做完的可移动事项明天再安排。":"今天的安排都核对过了。"):v.message}</p>
     </div>
     <img className={v.preferences.motion?"today-wake":""} src="/favicon.png" alt="小涟"/>
    </div>
    <div className="td-tools">
      <div>{tabs.map(([id,label,Icon])=><button key={id} aria-pressed={id===active} onClick={()=>choose(id)}><Icon size={15}/>{label}</button>)}</div>
      {active==="agenda"&&<div>
       <button title="撤销最近一次安排调整" disabled={!v.undo||busy} onClick={()=>submit({action:"undo"})}><Undo2 size={14}/>撤销</button>
       <button aria-pressed={v.plan.light} disabled={busy} onClick={()=>submit({action:"light"})}><Coffee size={14}/>{v.plan.light?"恢复节奏":"轻松一点"}</button>
      </div>}
    </div>
    {error&&!panel&&<p role="alert">{error} <button onClick={()=>void read()}>刷新</button></p>}
    <div className="td-body" key={active}>
     <DailyContext date={v.date}/>
     {active==="agenda"&&<div className="td-grid">
       <section className="td-list"><div className="td-head"><h3>今天的安排</h3><button disabled={busy} onClick={()=>open("meeting")}>＋ 临时会议</button></div>
        {v.agenda.map((slot,i)=>{
          const item=v.plan.items.find(t=>t.id===slot.id);
          return item&&<TaskRow key={item.id+"-"+i} task={item} view={v} slot={slot} busy={busy} edit={()=>open(item)} submit={submit}/>
        })}
        {!pending.length&&<div className="td-empty"><Sun size={29}/><h3>{done.length?"今天的事情做完了":"先从一件重要的事开始"}</h3><p>添加一个任务或约定，小涟会按可用时间安排。</p>
          <Button size="sm" onClick={()=>open("new")}>安排第一件事</Button></div>}
        {done.map(item=><TaskRow key={item.id} task={item} busy={busy} view={v} submit={submit} edit={()=>{}}/>)}
       </section>
       <aside className="td-side">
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
       <h3 className="td-own">本月足迹</h3>
       {month.map(m=><p key={m.date}>{m.date}　完成 {m.done} 项 · 待核对 {m.pending} 项 · 已计时 {m.minutes} 分钟</p>)}
      </section><aside className="td-side">
       <h3><Moon size={17}/> 近期节奏</h3>
       <p>近 7 天完成 {count(7)} 项，近 30 天完成 {count(30)} 项。</p>
       <p>完成两次同类计时后，新任务可以采用历史用时建议。</p>
       {Object.entries(v.samples).map(([type,list])=><p key={type}>{type} · 最近 {list.length} 次计时</p>)}
       {Object.keys(v.samples).length>0&&<button className="td-link" onClick={()=>submit({action:"forget"})}>清除用时偏好</button>}
       <Button variant="secondary" size="sm" onClick={()=>go("/proactive")}>查看动态</Button>
      </aside></div>}
    </div>
   </div>}
   {props&&panel&&(panel==="settings"?<DaySettings {...props}/>:<ItemForm {...props} fixed={panel==="meeting"} item={typeof panel==="object"?panel:undefined}/>)}
 </PageShell>
}
