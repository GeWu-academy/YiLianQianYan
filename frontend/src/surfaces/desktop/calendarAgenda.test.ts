import {describe,it,expect} from "vitest";
import {calendarRows,type CalendarSnapshot} from "./calendarAgenda";
import type {AgendaRow} from "./desktopWorkbenchApi";

const date="2026-12-19";
function row(id:string,opts:Partial<AgendaRow>={}):AgendaRow{
 return {id,title:id,minutes:30,start:null,before:false,date,deadline:null,deadline_only:false,...opts};
}
function sample(selected:string|null,month="2026-12"):CalendarSnapshot {
 return {scope:"example",selection:{month,date:selected},agenda:{
   date,revision:1,done:0,today:[row("meeting",{start:570}),row("same",{deadline:date})],
   upcoming:[
     row("deadline",{date:"2027-01-01",deadline:"2027-01-01",before:true,deadline_only:true,minutes:0}),
     row("report",{date:"2026-12-22",deadline:"2026-12-24"}),
     row("old",{date:"2026-12-17",deadline:"2026-12-17",deadline_only:true,minutes:0})
   ],deferred:[row("tomorrow")]
 }};
}
const rows=(s:CalendarSnapshot)=>calendarRows(s).sections.flatMap(([,items])=>items);
describe("Windows taskbar calendar",()=>{
 it("opens with overdue and upcoming items and does not count the same task twice",()=>{
   const result=calendarRows(sample(null));
   expect(result.count).toBe(6);
   expect(result.sections.map(([title])=>title)).toEqual(["已逾期","今天","明天","接下来"]);
   expect(result.date).toBe(date);
 });
 it("keeps a deadline on its original date even when marked before it",()=>{
   expect(rows(sample("2026-12-31"))).toEqual([]);
   expect(rows(sample("2027-01-01"))).toMatchObject([{item:{id:"deadline",minutes:0,before:true},due:true,scheduled:false}]);
 });
 it("separates the work date and deadline, combines same-day matches and shows deferred work tomorrow",()=>{
   expect(rows(sample("2026-12-22"))).toMatchObject([{item:{id:"report"},due:false,scheduled:true}]);
   expect(rows(sample("2026-12-24"))).toMatchObject([{item:{id:"report"},due:true,scheduled:false}]);
   expect(rows(sample(date))).toMatchObject([{item:{id:"same"},due:true,scheduled:true},{item:{id:"meeting"},due:false,scheduled:true}]);
   expect(rows(sample("2026-12-20"))[0].item.id).toBe("tomorrow");
 });
 it("filters a different month until the user selects a specific date",()=>{
   expect(calendarRows(sample(null,"2027-01")).date).toBeNull();
   expect(rows(sample(null,"2027-01")).map(r=>r.item.id)).toEqual(["deadline"]);
 });
});
