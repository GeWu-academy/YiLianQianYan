import {createContext,useContext,useEffect,useMemo,useState,type ReactNode} from "react";
import {CalendarDays,ChevronLeft,ChevronRight,FolderOpen,House,Inbox,MessageSquareText,Plus, type LucideIcon} from "lucide-react";
import type {Card,DesktopPage,DesktopPlan,Snapshot} from "./desktopWorkbenchApi";
import {openTarget} from "./desktopWorkbenchApi";
import {indexDays,monthCells,stepMonth} from "./sceneLayout";
import MinuteClock from "./MinuteClock";
import "./sceneWidgets.css";

import {calendarSize} from "./deskWidgets";
type DayView={
  date?:string;today:string;days:ReturnType<typeof indexDays>;linked:boolean;
  choose:(date?:string)=>void;home:()=>void;notice:(text:string)=>void;
};
const CalendarContext=createContext<DayView|null>(null);
export const useSceneCalendar=()=>useContext(CalendarContext);

export function SceneDateProvider({page,plan,children,editing,home,notice}:{
  page?:DesktopPage;plan?:DesktopPlan;editing:boolean;children:ReactNode;
  home:()=>void;notice:(text:string)=>void
}){
  const [date,setDate]=useState<string>();
  const days=useMemo(()=>plan?indexDays(plan):new Map<string,DesktopPlan["today"]>(),[plan]);
  const linked=!!plan&&!editing&&!!page?.cards.some(calendarSize)&&page.cards.some(c=>c.kind==="agenda");
  useEffect(()=>{setDate(undefined);},[linked,plan?.date]);
  return <CalendarContext.Provider value={{days,linked,date:linked?date:undefined,today:plan?.date??"",choose:setDate,home,notice}}>
    {children}
  </CalendarContext.Provider>;
}

export function SceneClock({visible,monthOnly=false}:{visible:boolean;monthOnly?:boolean}){
  const calendar=useSceneCalendar();
  const [view,setView]=useState<string>();
  const today=calendar?.today||new Date().toLocaleDateString("sv-SE");
  const current=today.slice(0,7);
  const month=view??current;
  const cells=monthCells(month);
  const move=(delta:number)=>{setView(stepMonth(month,delta));calendar?.choose();};
  const reset=()=>{setView(undefined);calendar?.choose();};
  return <div className="ds-clock" data-month-only={monthOnly||undefined}>
    {!monthOnly&&<MinuteClock visible={visible}/>}
    <div className="ds-month" role="group" aria-label="月历">
      <header>
        <button type="button" onClick={reset} title="回到本月并清除日期筛选" aria-label="回到本月">{month.slice(0,4)} 年 {Number(month.slice(5))} 月</button>
        <button type="button" aria-label="上个月" onClick={()=>move(-1)}><ChevronLeft size={15}/></button>
        <button type="button" aria-label="下个月" onClick={()=>move(1)}><ChevronRight size={15}/></button>
      </header>
      <div className="ds-days" style={{gridTemplateRows:"repeat("+(1+cells.length/7)+",1fr)"}}>
        {Array.from("一二三四五六日").map(d=><span key={d}>{d}</span>)}
        {cells.map((date,i)=>{
          if(!date)return <i key={i}/>;
          const rows=calendar?.days.get(date)??[];
          const label=date+" · "+(rows.length?rows.length+" 项":"无安排");
          const selected=calendar?.date===date;
          return <button type="button" key={date} disabled={!calendar?.linked} title={label} aria-label={label}
            aria-pressed={selected} aria-current={today===date?"date":undefined}
            data-event={rows.some(row=>row.deadline===date)?"due":rows.length?"plan":undefined}
            onClick={()=>calendar?.choose(selected?undefined:date)}>{Number(date.slice(-2))}</button>;
        })}
      </div>
    </div>
  </div>;
}

type DockItem={name:string;icon:LucideIcon;run:()=>void;tone:string};
export function SceneDock({card,snapshot,busy,onOpen,onConfigure}:{
  card:Card;snapshot:Snapshot;busy:boolean;onOpen:(card:Card)=>void;onConfigure:()=>void;
}){
  const calendar=useSceneCalendar();
  const {conversations,workspaces,approvals}=snapshot.catalog;
  const project=workspaces.find(w=>w.status!=="archived");
  const recent=conversations[0];
  const items:DockItem[]=[
    {name:"返回桌面首页",icon:House,run:()=>calendar?.home(),tone:"blue"},
    {name:"打开计划",icon:CalendarDays,tone:"coral",run:()=>void openTarget(snapshot.scope,"agenda",null).catch(e=>calendar?.notice(String(e)))},
  ];
  if(project)items.push({name:"打开空间 · "+project.title,icon:FolderOpen,tone:"amber",run:()=>onOpen({...card,kind:"workspace",resource_id:project.id})});
  if(recent)items.push({name:"继续对话 · "+recent.title,icon:MessageSquareText,tone:"mint",run:()=>onOpen({...card,kind:"conversation",resource_id:recent.id})});
  items.push({name:"待确认 · "+approvals.length+" 项",icon:Inbox,tone:"lilac",run:()=>onOpen({...card,kind:"approval",resource_id:null})},
    {name:"换成常用应用",icon:Plus,tone:"add",run:onConfigure});
  return <div className="ds-dock" role="group" aria-label="快捷栏">
    {items.map(({name,icon:Icon,run,tone})=><button key={tone} type="button" disabled={busy}
      aria-label={name} title={name} data-tone={tone} onClick={run}>
      <span><Icon strokeWidth={1.8}/></span>{tone==="lilac"&&approvals.length>0&&<i/>}
    </button>)}
  </div>;
}
