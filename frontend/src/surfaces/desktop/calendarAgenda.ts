import type {AgendaRow,DesktopPlan} from "./desktopWorkbenchApi";
import {moveDay} from "../../features/today/deadline";

export type CalendarSelection={month:string;date:string|null};
export type CalendarSnapshot={scope:string;selection:CalendarSelection;agenda:DesktopPlan};
export type CalendarRow={item:AgendaRow;date:string;scheduled:boolean;due:boolean};

export function calendarRows({agenda,selection}:CalendarSnapshot){
  const today=agenda.date;
  const all:CalendarRow[]=[];
  function add(item:AgendaRow,scheduled:string|null){
    // A deadline is an all-day marker. Never create a time slot for it.
    const due=item.deadline;
    if(due)all.push({item,date:due,due:true,scheduled:scheduled===due});
    if(scheduled && scheduled!==due)all.push({item,date:scheduled,due:false,scheduled:true});
  }
  for(const item of agenda.today)add(item,today);
  for(const item of agenda.deferred??[])add(item,moveDay(today,1));
  for(const item of agenda.upcoming)add(item,item.deadline_only?null:item.date);
  all.sort((a,b)=>a.date.localeCompare(b.date)||Number(b.due)-Number(a.due)||
    (a.item.start??1440)-(b.item.start??1440));
  const currentMonth=today.startsWith(selection.month+"-");
  const date=selection.date??(currentMonth?today:null);
  // Opening Win+N starts with no selected day. Include approaching deadlines
  // across the month boundary until a day is explicitly selected.
  const rows=all.filter(row=>selection.date?row.date===selection.date:
    currentMonth?true:row.date.startsWith(selection.month+"-"));
  const sections=new Map<string,CalendarRow[]>();
  for(const row of rows){
    const key=selection.date?(row.due?"当天截止":"当天安排"):
      row.date<today?"已逾期":row.date===today?"今天":row.date===moveDay(today,1)?"明天":"接下来";
    const group=sections.get(key)??[];
    group.push(row);
    sections.set(key,group);
  }
  return {date,sections:[...sections],count:new Set(rows.map(row=>row.item.id)).size};
}
