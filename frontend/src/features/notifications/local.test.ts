import {it,expect,vi} from "vitest";
import {notifyLocal} from "../../surfaces/desktop/desktopWorkbenchApi";
import {agendaDeliveryHint,deliver,eventNotice,upcoming,setting,softwareInterval} from "./local";
import type {Day,Item} from "../today/day";
import type {ProductEvent} from "../../api/events";
vi.mock("../../surfaces/desktop/desktopWorkbenchApi",()=>({notifyLocal:vi.fn()}));
const view={date:"2026-12-15",enabled:true,activity:"idle",plan:{items:[{id:"one",title:"private"}]},agenda:[{id:"one",start:545}]} as Day;
const deadlineView=(patch:Partial<Item>={}):Day=>({
  ...view,agenda:[],plan:{...view.plan,items:[],upcoming:[{
    ...view.plan.items[0],date:view.date,deadline_only:true,minutes:0,reminders:[600,600,900],...patch
  }]}
});

it("delivers exactly one private notification per explicit minute, even after repeated checks",async()=>{
 const map=new Map<string,string>();
 vi.stubGlobal("localStorage",{getItem:(k:string)=>map.get(k),setItem:(k:string,v:string)=>map.set(k,v),removeItem:(k:string)=>map.delete(k)});
 vi.stubGlobal("document",{fullscreenElement:null});
 const emit=vi.fn();
 vi.stubGlobal("window",{dispatchEvent:emit});
 vi.stubGlobal("CustomEvent",class{constructor(public type:string,public payload:unknown){}});
 vi.useFakeTimers();
 vi.mocked(notifyLocal).mockClear();
 try{
   const plan=deadlineView();
   const check=async(hour:number,minute:number,second=0)=>{
     vi.setSystemTime(new Date(2026,11,15,hour,minute,second));
     const notices=upcoming(plan,new Date());
     await Promise.all(notices.map(notice=>deliver(notice,plan)));
   };
   await check(10,0);
   expect(notifyLocal).not.toHaveBeenCalled();
   map.set(setting("agenda"),"on");
   await check(9,55);
   await check(9,59,59);
   expect(notifyLocal).not.toHaveBeenCalled();
   await Promise.all([check(10,0),check(10,0)]);
   await check(10,0,30);
   await check(14,55);
   expect(notifyLocal).toHaveBeenCalledTimes(1);
   await check(15,0);
   await check(15,0,30);
   expect(vi.mocked(notifyLocal).mock.calls).toEqual([
     ["今日计划","10:00 待办提醒"],["今日计划","15:00 待办提醒"]
   ]);
   expect(map.get("yilian.notice.recent")).not.toContain("private");
   expect(emit.mock.calls.map(([e])=>[e.type,e.payload.detail])).toEqual([
     ["yilian:pet-agenda-due",{message:"10:00 待办提醒",fullscreenOnly:false}],
     ["yilian:pet-agenda-due",{message:"15:00 待办提醒",fullscreenOnly:false}],
   ]);
 }finally{vi.useRealTimers();vi.unstubAllGlobals();vi.mocked(notifyLocal).mockClear();}
});

it("filters completed, deferred, unconfigured, and out-of-date deadlines by local calendar day",()=>{
 const atTen=new Date(2026,11,15,10,0);
 for(const patch of [{completed:view.date},{deferred:true},{reminders:[]},{reminders:undefined},
   {deadline:"2026-12-16"},{date:"2026-12-14"},{deadline_only:false}]){
    expect(upcoming(deadlineView(patch),atTen)).toEqual([]);
 }
 expect(upcoming(deadlineView(),new Date(2026,11,16,10,0))).toEqual([]);
 expect(upcoming(deadlineView(),new Date(2026,11,15,10,1))).toEqual([]);
 expect(upcoming(deadlineView({reminders:[0]}),new Date(2026,11,15,0,0))).toHaveLength(1);
 expect(upcoming(deadlineView({date:"2026-12-14",deadline:view.date}),atTen)).toHaveLength(1);
});

it("explains actual notification prerequisites without changing the switch",()=>{
 const day=deadlineView();
 expect(agendaDeliveryHint(day,true,false)).toContain("日程提醒");
 expect(agendaDeliveryHint({...day,enabled:false},true,true)).toContain("开启主动助手");
 expect(agendaDeliveryHint({...day,paused:true},true,true)).toContain("恢复跟进");
 expect(agendaDeliveryHint({...day,activity:"quiet"},true,true)).toContain("静默");
 expect(agendaDeliveryHint(day,false,true)).toContain("Windows");
 expect(agendaDeliveryHint(day,true,true)).toBe("");
});
it("only reminds about active upcoming slots and keeps their names private",()=>{
  const due=upcoming(view,new Date(2026,11,15,9,0));
  expect(due[0].message).toContain("09:05");
  expect(JSON.stringify(due)).not.toContain("private");
  expect(upcoming(view,new Date(2026,11,15,9,6))).toEqual([]);
  expect(upcoming(view,new Date(2026,11,15,8,59))).toEqual([]);
  expect(upcoming({...view,plan:{...view.plan,items:[]}},new Date(2026,11,15,9,0))).toEqual([]);
});
it("uses committed events and ignores intermediate statuses",()=>{
  const event={namespace:"automation",source:"test",timestamp:1,schema_version:1,id:"1",type:"automation.personal.updated",payload:{status:"completed",occurrence_id:"task",automation_id:"a"}} as ProductEvent;
  expect(eventNotice(event)?.kind).toBe("tasks");
  event.payload.status="running";
  expect(eventNotice(event)).toBeUndefined();
  expect(eventNotice({...event,type:"proactive.message"})?.kind).toBe("assistant");
  expect(eventNotice({...event,type:"software.monitor.alert"})).toBeUndefined();
});
it("requires opt in and respects quiet time, pauses and concurrent duplicates",async()=>{
 const map=new Map<string,string>();
 vi.stubGlobal("localStorage",{getItem:(k:string)=>map.get(k),setItem:(k:string,v:string)=>map.set(k,v),removeItem:(k:string)=>map.delete(k)});
 vi.stubGlobal("document",{fullscreenElement:null});
 try{
   const note=upcoming(view,new Date(2026,11,15,9,0))[0];
   await deliver(note,view);
   map.set(setting("agenda"),"on");
   await deliver(note,{...view,activity:"quiet"});
   await deliver(note,{...view,paused:true});
   expect(notifyLocal).not.toHaveBeenCalled();
   await Promise.all([deliver(note,view),deliver(note,view)]);
   await deliver(note,view);
   expect(notifyLocal).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllGlobals();}
});

it("keeps unread hints separate from actual chat and drops private text",()=>{
 const event:ProductEvent={namespace:"software",type:"software.monitor.alert",source:"test",timestamp:12,schema_version:1,id:"s1",
  payload:{registration_id:"app",alert:{kind:"unread_increased",id:"same",summary:"私人内容"}}};
 expect(eventNotice(event)?.message).toBe("未读数增加");
 expect(eventNotice({...event,id:"s2"})?.key).toBe("same");
 expect(JSON.stringify(eventNotice(event))).not.toContain("私人内容");
 event.payload.alert={kind:"wechat_messages_received",id:"s3"};
 expect(eventNotice(event)).toMatchObject({title:"微信",message:"收到新消息"});
});

it("limits bursts per software and alert type, with no fallback for control changes",async()=>{
 const map=new Map<string,string>([[setting("software"),"on"]]);
 vi.stubGlobal("localStorage",{getItem:(k:string)=>map.get(k),setItem:(k:string,v:string)=>map.set(k,v),removeItem:(k:string)=>map.delete(k)});
 vi.stubGlobal("document",{fullscreenElement:null});
 vi.useFakeTimers();
 vi.mocked(notifyLocal).mockClear();
 try {
  const alert=(id:string,app="a",kind="wechat_messages_received")=>eventNotice({
   namespace:"software",type:"software.monitor.alert",source:"test",timestamp:Date.now(),schema_version:1,id,
   payload:{registration_id:app,alert:{kind,id}}
  });
  expect(alert("ignored","a","window_content_changed")).toBeUndefined();
  await Promise.all([deliver(alert("1"),view),deliver(alert("2"),view)]);
  await deliver(alert("3"),view);
  expect(notifyLocal).toHaveBeenCalledTimes(1);
  await deliver(alert("4","b"),view);
  await deliver(alert("5","a","unread_increased"),view);
  expect(notifyLocal).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(softwareInterval);
  await deliver(alert("6"),view);
  expect(notifyLocal).toHaveBeenCalledTimes(4);
 }finally{vi.useRealTimers();vi.unstubAllGlobals();}
});
