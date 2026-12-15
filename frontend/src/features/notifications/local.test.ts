import {it,expect,vi} from "vitest";
import {notifyLocal} from "../../surfaces/desktop/desktopWorkbenchApi";
import {deliver,eventNotice,upcoming,setting} from "./local";
import type {Day} from "../today/day";
import type {ProductEvent} from "../../api/events";
vi.mock("../../surfaces/desktop/desktopWorkbenchApi",()=>({notifyLocal:vi.fn()}));
const view={date:"2026-12-15",enabled:true,activity:"idle",plan:{items:[{id:"one",title:"private"}]},agenda:[{id:"one",start:545}]} as Day;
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
  expect(eventNotice({...event,type:"software.monitor.alert"})?.kind).toBe("software");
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
 expect(eventNotice(event)?.title).toContain("未读数");
 expect(eventNotice({...event,id:"s2"})?.key).toBe("same");
 expect(JSON.stringify(eventNotice(event))).not.toContain("私人内容");
 event.payload.alert={kind:"wechat_messages_received",id:"s3"};
 expect(eventNotice(event)?.title).toContain("微信会话");
});
