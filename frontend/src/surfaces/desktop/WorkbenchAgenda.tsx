import {useSceneCalendar} from "./SceneWidgets";
import {useContext, useState} from "react";
import {AgendaSaved} from "./useWorkbenchSnapshot";
import {ArrowUpRight, CheckCheck, Circle, ListChecks} from "lucide-react";
import {clock} from "../../features/today/day";
import DeadlineBadge from "../../features/today/DeadlineBadge";
import {dateLabel} from "../../features/today/deadline";
import {openTarget, updateAgenda, type AgendaRow, type Snapshot} from "./desktopWorkbenchApi";
import "./workbenchAgenda.css";

import {agendaViews,rowSection,type AgendaTab as Tab} from "./agendaViews";
export default function WorkbenchAgenda({snapshot,busy,focus=false}:{snapshot:Snapshot;busy:boolean;focus?:boolean}) {
  const {agenda:plan,scope}=snapshot;
  const acceptAgenda=useContext(AgendaSaved);
  const [selected,select]=useState<Tab>();
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const {lists,total,nearest,first,scheduled}=agendaViews(plan);
  const tab=selected??first;
  const scene=useSceneCalendar();
  const date=scene?.date;
  const rows=date?scene.days.get(date)??[]:lists[tab];
  const tabs=[["today","今天"],["due","截止"],["later","后续"]] as const;
  async function act(action:"open"|"finish"|"today",item?:AgendaRow){
    setPending(true);
    setError("");
    try {
      if(action==="open") await openTarget(scope,"agenda",item?.id??null);
      else if(item && plan){
        const next=await updateAgenda(scope,plan,item.id,action);
        acceptAgenda(scope,next);
        if(action==="today" && next.today.some(t=>t.id===item.id))select("today");
        else if(action==="finish" && rows.length===1)select(undefined);
        const signal=new BroadcastChannel("yilian:plan-updates");
        signal.postMessage("changed");
        signal.close();
      }
    }catch(reason){
      setError(reason instanceof Error?reason.message:"请刷新计划后再试");
      const signal=new BroadcastChannel("yilian:plan-updates");
      signal.postMessage("refresh");
      signal.close();
    }finally{setPending(false);}
  }
  const disabled=busy||pending;
  const done=plan?.done??0;
  const next=tab==="today"&&!date&&plan&&rows.length<=2?lists.due.filter(t=>(t.deadline??t.date)>plan.date&&!scheduled.has(t.id)).slice(0,2):[];
  const percent=Math.round(100*done/Math.max(1,total+done));
  return <section className="dw-agenda" aria-label="桌面待办清单" aria-busy={pending}>
    <button type="button" className="dwa-heading" disabled={disabled} onClick={()=>void act("open")} aria-label="打开今日计划">
      <ListChecks size={18}/><strong>{focus?"专注清单":"待办清单"}</strong>
      <span className="dwa-total" title="同一事项在不同分类中只计一次">{plan && (total?total+" 项待办":plan.done?"已完成 "+plan.done+" 项":"暂无待办")}</span>{plan&&nearest&&<DeadlineBadge className="dwa-mini" date={nearest} today={plan.date} compact/>}{plan&&<span className="ds-progress" title={"已完成 "+done+" 项"} aria-label={"已完成 "+done+" 项"}>
        <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15"/><circle cx="18" cy="18" r="15" pathLength="100" strokeDasharray={percent+" 100"}/></svg>
        <b>{percent}<small>%</small></b></span>}<ArrowUpRight size={15}/>
    </button>
    {date&&<button type="button" className="ds-filter" onClick={()=>scene?.choose()} aria-label="清除日期筛选">
      <span>{Number(date.slice(5,7))}月{Number(date.slice(-2))}日 · {rows.length} 项</span><b>查看全部 ×</b></button>}
    {plan && !date && <div className="dwa-tabs" role="group" aria-label="待办分类">
      {tabs.map(([key,label])=><button type="button" key={key} aria-pressed={tab===key}
        onClick={()=>{select(key);setError("");}}>{label} <b>{lists[key].length}</b></button>)}
    </div>}
    {error&&<button type="button" role="alert" className="dwa-error" onClick={()=>setError("")}>{error}</button>}
    <div key={date??tab} data-view={date?"date":tab} className="dwa-list" onWheel={e=>e.stopPropagation()}>
      {plan&&rows.map(item=>{
        const due=item.deadline;
        const label=due===plan.date?(item.before?"今天之前":"今天截止"):due?dateLabel(due,plan.date)+(item.before?" 前":" 截止"):"";
        const section=rowSection(item,scheduled);
        const detail=section==="due"?label:section==="later"?dateLabel(item.date,plan.date)+" 做 · "+item.minutes+" 分钟":
          (item.start===null?"待排":clock(item.start))+" · "+item.minutes+" 分钟";
        return <div className="dwa-row" key={item.id} data-due-now={due===plan.date||undefined}>
          <button className="dwa-check" aria-label={"确认完成 "+item.title} title="标记完成" disabled={disabled}
            onClick={()=>void act("finish",item)}><Circle size={17}/></button>
          <button className="dwa-link" title={item.title+"　"+label} disabled={disabled}
            onClick={()=>void act("open",item)}><b>{item.title}</b><small>{detail}</small></button>
          {section==="later"?<button className="dwa-sooner" disabled={disabled} aria-label={"今天做 "+item.title}
            onClick={()=>void act("today",item)}>今天做</button>:
            due&&<DeadlineBadge date={due} today={plan.date} compact/>}
        </div>;
      })}
      {plan&&next.length>0&&rows.length>0&&<div className="dwa-up-next">
        <button type="button" className="dwa-all-due" onClick={()=>select("due")}>接下来 <ArrowUpRight size={13}/></button>
        {next.map(t=><button type="button" key={t.id} className="dwa-preview" disabled={disabled}
          title={t.title} onClick={()=>void act("open",t)}><span>{t.title}</span>
          <DeadlineBadge date={t.deadline??t.date} today={plan.date} compact/></button>)}
      </div>}
      {rows.length===0&&<div className="dwa-empty" role="status"><CheckCheck size={20}/>
        {!plan?"暂未读到计划":date?"这一天暂无安排":tab==="today"?(plan.done?"今天已完成 "+plan.done+" 项":"今天还没有安排"):tab==="due"?"暂无截止待办":"暂无后续安排"}</div>}
    </div>
  </section>;
}
