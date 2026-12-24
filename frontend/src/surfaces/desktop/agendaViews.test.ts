import {it,expect,describe} from "vitest";
import {agendaViews,rowSection} from "./agendaViews";
import type {AgendaRow,DesktopPlan} from "./desktopWorkbenchApi";
const date="2026-12-20";
function due(id:string,on=date):AgendaRow{
  return {id,date:on,title:"自检工程实践",deadline:on,deadline_only:true,before:false,start:null,minutes:0};
}
function plan(today:AgendaRow[],upcoming:AgendaRow[]):DesktopPlan{
  return {date,revision:1,done:0,today,upcoming};
}
describe("desktop agenda filters",()=>{
  it("counts a deadline today in both views, once in the total, without scheduling it",()=>{
    const items=[due("now"),...Array.from({length:10},(_,i)=>due("future"+i,"2026-12-24"))];
    const view=agendaViews(plan([],items));
    expect(view.first).toBe("today");
    expect(view.lists.today).toEqual([items[0]]);
    expect(view.lists.due).toHaveLength(11);
    expect(view.total).toBe(11);
    expect(rowSection(items[0],view.scheduled)).toBe("due");
    expect(items[0].minutes).toBe(0);
  });
  it("retains scheduled items, uses the effective deadline, ignores stale duplicate projections",()=>{
    const meeting={...due("meet"),deadline_only:false,minutes:35,start:640};
    const now={...due("now"),date:"2026-12-18"};
    const later={...due("next","2026-12-23"),deadline_only:false};
    const view=agendaViews(plan([meeting],[due("meet"),now,now,due("past","2026-12-19"),later]));
    expect(view.lists.today).toEqual([meeting,now]);
    expect(view.lists.later).toEqual([later]);
    expect(view.total).toBe(4);
    expect(view.nearest).toBe("2026-12-19");
    expect(rowSection(meeting,view.scheduled)).toBe("today");
  });
  it("advances at midnight and after completion, with a distinct empty state",()=>{
    const next=due("tomorrow","2026-12-21");
    const original=plan([],[next]);
    expect(agendaViews(original).first).toBe("due");
    expect(agendaViews({...original,date:next.date}).lists.today).toEqual([next]);
    expect(agendaViews(plan([],[]))).toMatchObject({first:"today",total:0});
    expect(agendaViews().total).toBe(0);
  });
});
