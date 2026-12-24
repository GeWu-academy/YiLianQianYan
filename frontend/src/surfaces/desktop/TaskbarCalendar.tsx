import {useCallback,useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {ArrowUpRight,CalendarCheck2,CalendarPlus,Check,Clock3,X} from "lucide-react";
import {clock} from "../../features/today/day";
import DeadlineBadge from "../../features/today/DeadlineBadge";
import {dateLabel} from "../../features/today/deadline";
import {calendarRows,type CalendarSnapshot,type CalendarRow} from "./calendarAgenda";
import "./taskbarCalendar.css";

function detail(row:CalendarRow,today:string){
  const {item,date,due,scheduled}=row;
  const suffix=due?(item.before?" 前":" 截止"):" 安排";
  const time=scheduled?(item.start==null?item.minutes+" 分钟":clock(item.start)+" 开始"):"";
  return [dateLabel(date,today)+suffix,time].filter(Boolean).join(" · ");
}

export default function TaskbarCalendar(){
  const [snapshot,setSnapshot]=useState<CalendarSnapshot|null>(null);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const serial=useRef(0);
  const refresh=useCallback(async()=>{
    const request=++serial.current;
    try{
      const next=await invoke<CalendarSnapshot|null>("taskbar_calendar_read");
      if(request===serial.current){setSnapshot(next);setError("");}
    }catch{
      if(request===serial.current){setSnapshot(null);setError("暂时无法读取待办");}
    }
  },[]);
  useEffect(()=>{
    let active=true;
    const events=listen<boolean>("taskbar-calendar:changed",({payload})=>{
      if(!active)return;
      ++serial.current;
      setSnapshot(null);setError("");setPending(false);
      if(payload)void refresh();
    });
    const signal=new BroadcastChannel("yilian:plan-updates");
    const changes=new BroadcastChannel("yilian:desktop-workbench-signals");
    signal.onmessage=()=>void refresh();
    changes.onmessage=({data})=>{if(data?.kind==="scope"){setSnapshot(null);void refresh();}};
    void events.then(()=>{if(active)void refresh();}).catch(()=>{if(active)setError("无法连接任务栏日历");});
    return ()=>{
      active=false;++serial.current;signal.close();changes.close();
      void events.then(stop=>stop()).catch(()=>undefined);
    };
  },[refresh]);
  useEffect(()=>{
    if(!snapshot)return;
    const timer=window.setInterval(refresh,30000);
    return ()=>clearInterval(timer);
  },[!!snapshot,refresh]);
  const list=snapshot&&calendarRows(snapshot);
  const date=list?.date;
  const month=snapshot?.selection.month;
  const heading=date&&snapshot?dateLabel(date,snapshot.agenda.date):month?month.slice(0,4)+" 年 "+Number(month.slice(5))+" 月":"日历待办";
  async function act(action:"open"|"add"|"dismiss",id?:string){
    setPending(true);setError("");
    try{
      await invoke("taskbar_calendar_action",{action,scope:snapshot?.scope,id,date});
    }catch(cause){
      setError(typeof cause==="string"?cause:"未能打开今日计划");
    }finally{setPending(false);}
  }
  return <main className="tc-panel" aria-label="任务栏日历待办">
    <header>
      <CalendarCheck2 aria-hidden="true" size={20}/>
      <h1>{heading}</h1>
      {list&&<span>{list.count} 项</span>}
      <button type="button" title="本次隐藏" aria-label="收起日历待办" onClick={()=>void act("dismiss")}><X size={16}/></button>
    </header>
    <div className="tc-list" key={snapshot?.scope+":"+heading+":"+snapshot?.selection.date}>
      {error&&<button type="button" className="tc-error" role="alert" onClick={()=>void refresh()}>{error} · 重试</button>}
      {!snapshot&&!error&&<p role="status">正在读取待办…</p>}
      {list&&snapshot&&(!list.count?<div className="tc-empty"><Check size={20}/>{date?"这一天没有待办":"这个月没有待办"}</div>:
        list.sections.map(([title,rows])=><section key={title} aria-label={title}>
          <h2>{title}</h2>
          {rows.map(row=><button key={row.item.id+"-"+row.date} className="tc-item" type="button"
            disabled={pending} title={row.item.title+" · "+detail(row,snapshot.agenda.date)} onClick={()=>void act("open",row.item.id)}>
            <span className="tc-copy"><b>{row.item.title}</b><small>{detail(row,snapshot.agenda.date)}</small></span>
            {row.due?<DeadlineBadge compact date={row.date} today={snapshot.agenda.date}/>:
              <span className="tc-time"><Clock3 size={14}/>安排</span>}
          </button>)}
        </section>))}
    </div>
    <footer>
      <button type="button" disabled={!date||pending} onClick={()=>void act("add")} title={date?"为这一天添加截止待办":"请在系统日历中选择日期"}><CalendarPlus size={15}/>{date?"添加待办":"请选日期"}</button>
      <button type="button" disabled={!snapshot||pending} onClick={()=>void act("open")}>查看全部<ArrowUpRight size={14}/></button>
    </footer>
  </main>;
}
