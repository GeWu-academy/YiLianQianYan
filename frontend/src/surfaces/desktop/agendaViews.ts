import type {AgendaRow,DesktopPlan} from "./desktopWorkbenchApi";

export type AgendaTab = "today"|"due"|"later";
export function agendaViews(plan?:DesktopPlan) {
  // Today and deadlines are filters over the same tasks. A due date must
  // never turn an all-day item into a scheduled block.
  const unique=new Map<string,AgendaRow>();
  const scheduled=new Set<string>();
  for(const item of plan?.today??[]){
    unique.set(item.id,item);
    scheduled.add(item.id);
  }
  for(const item of plan?.upcoming??[])if(!unique.has(item.id))unique.set(item.id,item);
  const all=[...unique.values()];
  const today=all.filter(t=>scheduled.has(t.id)||t.deadline===plan?.date||
    (!t.deadline_only||!t.deadline)&&t.date===plan?.date);
  const due=all.filter(t=>t.deadline_only).sort((a,b)=>(a.deadline??a.date).localeCompare(b.deadline??b.date));
  const later=all.filter(t=>!scheduled.has(t.id)&&!t.deadline_only&&t.date!==plan?.date);
  const nearest=all.flatMap(t=>t.deadline?[t.deadline]:[]).sort()[0];
  const first:AgendaTab=today.length||!all.length?"today":due.length?"due":"later";
  return {lists:{today,due,later},total:unique.size,nearest,first,scheduled};
}

export function rowSection(item:AgendaRow,scheduled:Set<string>):AgendaTab{
  return item.deadline_only?"due":scheduled.has(item.id)?"today":"later";
}
