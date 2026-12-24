import {expect,it} from "vitest";
import {agendaPreview,category,clock,dayGreeting,dayProgress,differences,estimate,minutes,recentDays,scheduleImpact,orderedReminders,reminderDraft,type Day,type Item} from "./day";

it("keeps all exact reminder times on edit and distinguishes removal from an unfinished time",()=>{
 const loaded=orderedReminders([900,600]).map(clock);
 expect(loaded).toEqual(["10:00","15:00"]);
 expect(reminderDraft(loaded)).toEqual({times:[600,900],incomplete:false,duplicate:false});
 expect(reminderDraft([...loaded,"10:00","00:00"])).toEqual({times:[0,600,900],incomplete:false,duplicate:true});
 expect(reminderDraft([""])).toMatchObject({incomplete:true});
 expect(reminderDraft([])).toEqual({times:[],incomplete:false,duplicate:false});
});

it("uses local periods, including noon after a late sign-in",()=>{
 expect([5,6,10,11,13,14,17,18,23].map(dayGreeting)).toEqual(["夜深了","早上好","早上好","中午好","中午好","下午好","下午好","晚上好","晚上好"]);
});
it("uses task history only after two samples, with outliers bounded by a median",()=>{
 expect(category("测试新功能")).toBe("开发");
 expect(estimate({"写作":[40]},"写报告")).toBeNull();
 expect(estimate({"写作":[40,621,43]},"项目报告")).toBe(45);
});
it("shows the time adjustment once per task even when split",()=>{
 const plan=(a:number)=>({plan:{items:[{id:"task",title:"设计稿"}]},agenda:[{id:"task",start:a},{id:"task",start:a+150}]} as Day);
 expect(differences(plan(540),plan(630))).toEqual(["设计稿  09:00 → 10:30"]);
 expect(differences(plan(540),plan(540))).toEqual([]);
});
it("round trips times without turning midnight into a missing deadline",()=>{
 for(const n of [0,30,60,1230,1439])expect(minutes(clock(n))).toBe(n);
 expect(minutes("")).toBeNull();
});
it("previews every segment of other movable items without reporting the edited or fixed item",()=>{
 const view=(end:number)=>({
   plan:{items:[{id:"self",title:"编辑"},{id:"fixed",title:"会议",at:600},{id:"other",title:"作业"}]},
   agenda:[{id:"self",start:580,end},{id:"fixed",start:600,end},{id:"other",start:540,end:560},{id:"other",start:800,end}]
 } as unknown as Day);
 expect(scheduleImpact(view(815),view(830),"self")).toEqual([
   {id:"other",title:"作业",from:"09:00–09:20、13:20–13:35",to:"09:00–09:20、13:20–13:50"}
 ]);
});
it("shows the first scheduled slot per task and separates deferred items from today's progress",()=>{
 const task:Item={id:"split",title:"读书",minutes:30,at:null,due:null,after:null,split:true,urgent:false,goal:null,date:"2026-12-15",completed:null,deferred:false,actual:null,started:null,source:"手动设置"};
 const view = {
   plan:{items:[task,{...task,id:"later",deferred:true},{...task,id:"done",completed:task.date},{...task,id:"first"}],light:false,morning:null},
   agenda:[{id:"first",start:540},{id:"split",start:600},{id:"split",start:810},{id:"later",start:null}].map(s=>({...s,end:null,issue:null}))
 };
 const result = dayProgress(view);
 expect([result.total,result.done.length,result.pending.length,result.deferred.length]).toEqual([3,1,2,1]);
 expect(agendaPreview(view).map(({task,slot})=>[task.id,slot?.start])).toEqual([["first",540],["split",600],["done",undefined]]);
});
it("shows unscheduled deadlines on an empty day without creating slots or increasing today's workload",()=>{
 const view={plan:{items:[],upcoming:[{id:"exam",date:"2026-12-28",deadline_only:true,minutes:0}]},agenda:[]} as unknown as Day;
 expect(agendaPreview(view).map(({task,slot})=>[task.id,slot])).toEqual([["exam",undefined]]);
 expect(dayProgress(view).total).toBe(0);
});
it("preserves days without records across a calendar year boundary",()=>{
 const history = [{date:"2026-01-02",done:0,pending:2,minutes:0},{date:"2025-12-30",done:3,pending:0,minutes:20}];
 const days = recentDays({date:"2026-01-02",history});
 expect(days[0].date).toBe("2025-12-27");
 expect(days.map(row=>row.summary?.done)).toEqual([undefined,undefined,undefined,3,undefined,undefined,0]);
});
