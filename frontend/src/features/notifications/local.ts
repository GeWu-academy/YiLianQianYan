import {incoming} from "./inbox";
import {clock, day, type Day} from "../today/day";
import {localDay} from "../today/deadline";
import type {ProductEvent} from "../../api/events";

export const categories = {
  agenda:"日程提醒",
  assistant:"小涟跟进",
  tasks:"任务结果与确认",
  software:"软件消息",
};
export type Kind = keyof typeof categories;
type Notice = {kind:Kind; key:string; title:string; message:string; source?:string};
export const setting = (kind:Kind) => "yilian.system.notice."+kind;
export const enabled = (kind:Kind) => localStorage.getItem(setting(kind))==="on";
export const agendaSettingEvent = "yilian:agenda-notice-setting";
export function agendaDeliveryHint(view:Pick<Day,"enabled"|"paused"|"activity">,native:boolean,optedIn:boolean) {
  if(!native)return "请在 Windows 客户端中开启本机通知，网页端只保存提醒时间。";
  const steps=[];
  if(!optedIn)steps.push("在「本机通知 → 通知设置」开启「日程提醒」");
  if(view.paused)steps.push("在「动态」中恢复跟进");
  else if(!view.enabled)steps.push("在「动态」中开启主动助手");
  if(steps.length)return "提醒未开启。请"+steps.join("，并")+"。";
  if(view.activity==="quiet")return "当前处于静默时段，静默期间不推送。";
  return "";
}
export const send = (title:string,message:string) => import("../../surfaces/desktop/desktopWorkbenchApi").then(api=>api.notifyLocal(title,message));

const outcomes:Record<string,string>={
  completed:"报告已保存", failed:"任务未完成",
  waiting_input:"请补充信息", waiting_approval:"请确认操作", needs_review:"请核对结果",
};
export function eventNotice(event:ProductEvent):Notice|undefined {
  const {type,id,payload}=event;
  if (!id) return;
  if (type==="proactive.message") return {kind:"assistant",key:id,title:"小涟跟进",message:"有新进展"};
  if (type==="software.monitor.alert"){
    const item=incoming(event);
    if (!item) return;
    const wechat = item.topic === "wechat_messages_received";
    const message = wechat ? "收到新消息" : item.topic === "unread_increased" ? "未读数增加" : "收到系统通知";
    return {kind:"software",key:item.id,title:wechat ? "微信" : "软件提醒",message,source:item.path+"/"+item.topic};
  }
  const {status,occurrence_id,automation_id}=payload;
  if(type==="automation.personal.updated" && typeof status==="string" && Object.prototype.hasOwnProperty.call(outcomes,status) && occurrence_id && automation_id)
    return {kind:"tasks",key:[automation_id,occurrence_id,status].join("/"),title:"个人助手",message:outcomes[status]};
}
export function upcoming(view:Day,now:Date): Notice[] {
  if(view.date!==localDay(now.getTime()))return [];
  const minute=now.getHours()*60+now.getMinutes();
  // A deadline has no time slot. Its own reminder minutes are exact, and
  // never inherit the five-minute lead time of scheduled appointments.
  const exact=(view.plan.upcoming??[]).flatMap(item=>{
    if(!item.deadline_only||item.completed||item.deferred||
       (item.deadline??item.date)!==view.date||!item.reminders?.includes(minute))return [];
    return [{kind:"agenda" as const,key:[view.date,item.id,minute].join("/"),title:"今日计划",message:clock(minute)+" 待办提醒"}];
  });
  const scheduled=view.agenda.flatMap(({id,start})=>{
    if(start===null || start<minute || start>minute+5 ||
      !view.plan.items.some(item=>item.id===id && !item.completed && !item.deferred && !item.deadline_only)) return [];
    return [{kind:"agenda" as const,key:[view.date,id,start].join("/"),title:"今日计划",message:clock(start)+" 日程即将开始"}];
  });
  return [...exact,...scheduled];
}
const recentKey="yilian.notice.recent";
const inflight=new Set<string>();
const lastSent=new Map<string,number>();
export const softwareInterval=5*60_000;
export async function deliver(notice?:Notice,snapshot?:Day){
  if (!notice || !enabled(notice.kind)) return;
  const key=notice.kind+":"+notice.key;
  const recent=()=> (localStorage.getItem(recentKey)??"").split("\n").filter(Boolean);
  const channel=notice.source??key;
  if (inflight.has(channel)||recent().includes(key)) return;
  const last=lastSent.get(channel);
  if (last!==undefined && Date.now()-last<softwareInterval) return;
  inflight.add(channel);
  try {
    const state=snapshot??await day();
    if (!enabled(notice.kind)||document.fullscreenElement) return;
    if ((notice.kind==="agenda"||notice.kind==="assistant") && (state.paused||!state.enabled)) return;
    if(notice.kind==="agenda" && typeof window!=="undefined") {
      // Windows reports fullscreen applications as quiet too. The pet bridge
      // checks user quiet hours and requires a native fullscreen match.
      window.dispatchEvent(new CustomEvent("yilian:pet-agenda-due",{detail:{message:notice.message,fullscreenOnly:state.activity==="quiet"}}));
    }
    if(state.activity==="quiet")return;
    await send(notice.title,notice.message);
    if(notice.source)lastSent.set(channel,Date.now());
    localStorage.setItem(recentKey,[...recent(),key].slice(-256).join("\n"));
    localStorage.removeItem("yilian.notice.lastError");
  }catch(error){
    localStorage.setItem("yilian.notice.lastError",String(error));
  }finally{inflight.delete(channel);}
}
