import {useCallback, useMemo, useState, type ReactNode} from "react";
import {useNavigate} from "react-router-dom";
import type {Element} from "hast";
import {ArrowUpRight,CalendarCheck2,CalendarDays,CalendarPlus,Check,Clock3,Quote,Table2} from "lucide-react";
import {Button,Modal,showToast} from "../../components/ui";
import {useDayPlan} from "./useDayPlan";
import type {Day,PlanEntry} from "./day";
import DeadlineBadge from "./DeadlineBadge";
import {dateLabel,deadlines,linkedItem,localDay,sameOrigin,type ChatContext,type Deadline} from "./deadline";
import "./deadline.css";

function planRoute(id:string){return "/today?item="+encodeURIComponent(id);}
function rowPlan(row:Deadline,origin:ChatContext,view?:Day){
  const chat={conversation_id:origin.conversation,message_id:origin.message,row:row.row};
  const saved=view && linkedItem(view,chat,row.title,row.date);
  const completed=saved?.completed ?? view?.completed_links?.find(entry=>sameOrigin(entry.chat,chat))?.completed;
  return {...row,chat,saved,completed};
}
type Row=ReturnType<typeof rowPlan>;
function proposal(row:Row):PlanEntry {
  return {chat:row.chat,title:row.title,minutes:0,deadline:row.date,planned:"",before:row.before};
}

export default function DeadlineTable({table,origin,children}:{table:Element;origin:ChatContext;children:ReactNode}){
  const rows=useMemo(()=>deadlines(table,origin.created),[table,origin.created]);
  if(!rows.length)return <>{children}</>;
  return <AgendaList rows={rows} origin={origin}>{children}</AgendaList>;
}

function AgendaList({rows,origin,children}:{rows:Deadline[];origin:ChatContext;children:ReactNode}){
  const navigate=useNavigate();
  const [original,showOriginal]=useState(false);
  const [draft,setDraft]=useState<PlanEntry[]>();
  const [selected,select]=useState<number[]>([]);
  const [notice,setNotice]=useState("");
  const reset=useCallback(()=>{setDraft(undefined);select([]);setNotice("");},[]);
  const {view,busy,error,save,read,clearError}=useDayPlan({editing:!!draft,onSwitch:reset});
  const today=view?.date ?? localDay(Date.now());
  const tasks=rows.map(row=>rowPlan(row,origin,view)).sort((a,b)=>
    (a.saved?.deadline||a.date||"9999").localeCompare(b.saved?.deadline||b.date||"9999"));
  const available=tasks.filter(row=>!row.completed&&!row.saved);
  const added=tasks.length-available.length;
  const first=tasks.find(row=>row.saved&&!row.completed)?.saved ?? tasks.find(row=>row.saved)?.saved;
  const begin=(batch:Row[])=>{
    clearError();setNotice("");
    const list=batch.slice(0,50);
    setDraft(list.map(proposal));
    select(list.map(row=>row.row));
  };
  const update=(row:number,patch:Partial<PlanEntry>)=>setDraft(old=>old?.map(item=>item.chat.row===row?{...item,...patch}:item));
  const entries=draft?.filter(item=>selected.includes(item.chat.row)) ?? [];
  const valid=entries.length>0 && entries.every(item=>available.some(row=>row.row===item.chat.row) && item.title.trim() && item.deadline &&
    (!item.planned ? item.minutes===0 : item.planned>=today && item.deadline>=item.planned &&
    item.minutes>=1 && item.minutes<=720 && Number.isInteger(item.minutes)));
  async function commit(){
    if(!valid||busy)return;
    const next=await save({action:"from_chat",entries});
    if(!next)return;
    const records=entries.map(entry=>linkedItem(next,entry.chat,entry.title.trim(),entry.deadline));
    if(records.some((item,i)=>!item || !sameOrigin(item.chat,entries[i].chat) ||
      item.date!==(entries[i].planned || entries[i].deadline) || !!item.deadline_only!==!entries[i].planned || item.deadline!==entries[i].deadline)){
      setNotice("尚未核对全部记录，请刷新计划后确认。");
      return;
    }
    reset();
    const destination=planRoute(records[0]!.id);
    showToast("已加入 "+entries.length+" 项安排","success",5000,{label:"查看计划",onClick:()=>navigate(destination)});
  }
  return <section className="deadline-sheet" aria-label="对话日程清单">
    <header>
      <strong><CalendarDays size={17}/>截止安排</strong>
      <span>{added ? "已关联 "+added+" / "+tasks.length : tasks.length+" 项"}</span>
      <button type="button" className="ds-original" aria-pressed={original} onClick={()=>showOriginal(!original)}>
        <Table2 size={14}/>{original?"看清单":"看原表"}
      </button>
      {available.length>0 ? <button type="button" className="ds-add" disabled={!view||busy||!!error} onClick={()=>begin(available)}>
        <CalendarPlus size={15}/>{added?"安排剩余项":"加入计划"}
      </button>:first && <button type="button" className="ds-add" onClick={()=>navigate(planRoute(first.id))}>查看计划<ArrowUpRight size={14}/></button>}
    </header>
    {original ? children : <div className="ds-list">
      {tasks.map(row=>{
        const date=row.saved?.deadline||row.date;
        const title=row.saved?.title??row.title;
        return <div key={row.row} className="ds-row" data-done={!!row.completed}>
          <div className="ds-task">
            <span className="ds-icon" data-saved={!!row.saved}>{row.completed?<Check size={14}/>:row.saved?<CalendarCheck2 size={15}/>:<Clock3 size={15}/>}</span>
            <div><b>{title}</b>
              <small title={row.raw}>{date?dateLabel(date,today)+(row.before?" 前":" 截止"):row.raw}
                {row.conflict && !row.saved && <em> · 星期已按日历校正</em>}
              </small>
              {row.detail && <small>{row.detail}</small>}
            </div>
          </div>
          {row.completed||!date?<span className="ds-count">{row.completed?"已完成":"待确认"}</span>:
            <DeadlineBadge className="ds-remaining" date={date} today={today}/>}
          <div className="ds-buttons">
            {origin.quote && <button type="button" title="引用这一项追问" aria-label={"追问 "+title}
              onClick={()=>origin.quote?.(title+" · "+(date?dateLabel(date,today)+(row.before?" 前":" 截止"):row.raw))}><Quote size={15}/></button>}
            {row.saved ? <button type="button" className="ds-view" aria-label={"查看计划 "+title} onClick={()=>navigate(planRoute(row.saved!.id))}>
              {row.completed?"查看":row.saved.deadline_only?"仅截止":row.saved.deferred?"已推迟":row.saved.date<=today?"今天做":row.saved.date.slice(5).replace("-","/")+" 做"}<ArrowUpRight size={14}/></button> :
              !row.completed && <button type="button" disabled={!view||busy||!!error} aria-label={"安排 "+title} onClick={()=>begin([row])}>安排</button>}
          </div>
        </div>;
      })}
    </div>}
    {!draft && error && <div className="ds-error" role="alert">{error}<button type="button" onClick={()=>void read()}>刷新计划</button></div>}
    {!view && !error && <div role="status" className="ds-error">正在核对计划…</div>}
    {draft && <Modal open size="lg" layout="compact" className="chat-plan-editor" title="加入计划"
      onClose={()=>{reset();clearError();}} closeDisabled={busy}
      footer={<>
        {(error||notice)&&<div role="alert" className="ds-error">{error||notice}
          <button type="button" onClick={()=>{setNotice("");void read();}}>刷新计划</button></div>}
        <Button variant="secondary" disabled={busy} onClick={()=>{reset();clearError();}}>取消</Button>
        <Button disabled={!valid} loading={busy} onClick={()=>void commit()}>确认加入 {entries.length} 项</Button>
      </>}>
      <div className="ds-review">
        <p>默认只记截止日，不占用时间。需要安排工作时，再为单项选择排期。{draft.length===50&&available.length>50?"本次先安排前 50 项。":""}</p>
        {draft.map(item=>{
          const key=item.chat.row, row=tasks.find(r=>r.row===key)!;
          const checked=selected.includes(key);
          return <section key={key} data-checked={checked}>
            <div>
              <input type="checkbox" aria-label={"选择 "+row.title} checked={checked} disabled={busy}
                onChange={()=>select(current=>checked?current.filter(i=>i!==key):[...current,key])}/>
              <input type="text" maxLength={500} aria-label={"事项 "+row.title} value={item.title} disabled={busy||!checked} onChange={e=>update(key,{title:e.target.value})}/>
            </div>
            <small>原文　{row.raw}{/[:：点时]/.test(row.raw) && " · 此处按日安排，不含具体时刻"}{row.conflict && " · 该日期是周"+("日一二三四五六"[new Date(row.date).getUTCDay()])+"，请确认"}</small>
            <fieldset disabled={!checked||busy}>
              <label>截止日<input type="date" value={item.deadline} onChange={e=>update(key,{deadline:e.target.value})}/></label>
              <button type="button" className="ds-schedule" aria-pressed={!!item.planned}
                aria-label={(item.planned?"改为仅截止 ":"另排时间 ")+row.title}
                onClick={()=>update(key,{planned:item.planned?"":today,minutes:0})}>
                {item.planned?"改为仅截止":"＋ 另排时间"}
              </button>
              {item.planned&&<>
                <label>安排日<input type="date" min={today} max={item.deadline} value={item.planned}
                  onChange={e=>update(key,{planned:e.target.value,minutes:e.target.value?item.minutes:0})}/></label>
                <label>预计分钟<input type="number" min="1" max="720" placeholder="请填写" value={item.minutes||""} onChange={e=>update(key,{minutes:Number(e.target.value)})}/></label>
              </>}
            </fieldset>
            {checked&&!item.deadline&&<div className="ds-error">请核对截止日。</div>}
            {checked && item.planned && (item.planned<today||item.planned>item.deadline) &&
              <div className="ds-error">请核对日期，安排日需在今天和截止日之间。</div>}
            {checked && (row.completed||row.saved) && <div className="ds-error">已有关联记录，请取消勾选。</div>}
          </section>;
        })}
      </div>
    </Modal>}
  </section>;
}
