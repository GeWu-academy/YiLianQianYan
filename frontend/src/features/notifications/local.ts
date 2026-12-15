import {incoming} from "./inbox";
import {clock, day, type Day} from "../today/day";
import type {ProductEvent} from "../../api/events";

export const categories = {
  agenda:"今日计划 · 提前 5 分钟",
  assistant:"小涟有新进展",
  tasks:"个人助手任务结果与确认",
  software:"已连接软件的监管提醒",
};
export type Kind = keyof typeof categories;
type Notice = {kind:Kind; key:string; title:string; message:string};
export const setting = (kind:Kind) => "yilian.system.notice."+kind;
export const enabled = (kind:Kind) => localStorage.getItem(setting(kind))==="on";
export const send = (title:string,message:string) => import("../../surfaces/desktop/desktopWorkbenchApi").then(api=>api.notifyLocal(title,message));

const outcomes:Record<string,string>={
  completed:"任务报告已保存。", failed:"任务未完成，请查看原因。",
  waiting_input:"任务需要补充信息。", waiting_approval:"有操作等待你确认。", needs_review:"执行结果需要核实。",
};
export function eventNotice(event:ProductEvent):Notice|undefined {
  const {type,id,payload}=event;
  if (!id) return;
  if (type==="proactive.message") return {kind:"assistant",key:id,title:"小涟有新进展",message:"打开小涟动态查看最新进展。"};
  if (type==="software.monitor.alert"){
    const item=incoming(event);
    return {kind:"software",key:item?.id??id,title:item?.title??"软件监管提醒",message:"打开忆涟千言查看详情。"};
  }
  const {status,occurrence_id,automation_id}=payload;
  if(type==="automation.personal.updated" && typeof status==="string" && Object.prototype.hasOwnProperty.call(outcomes,status) && occurrence_id && automation_id)
    return {kind:"tasks",key:[automation_id,occurrence_id,status].join("/"),title:"个人助手",message:outcomes[status]};
}
export function upcoming(view:Day,now:Date): Notice[] {
  const minute=now.getHours()*60+now.getMinutes();
  return view.agenda.flatMap(({id,start})=>{
    if(start===null || start<minute || start>minute+5 ||
      !view.plan.items.some(item=>item.id===id && !item.completed && !item.deferred)) return [];
    return [{kind:"agenda" as const,key:[view.date,id,start].join("/"),title:"今日计划",message:clock(start)+" 有一项安排，请打开今日计划查看。"}];
  });
}
const recentKey="yilian.notice.recent";
const inflight=new Set<string>();
export async function deliver(notice?:Notice,snapshot?:Day){
  if (!notice || !enabled(notice.kind)) return;
  const key=notice.kind+":"+notice.key;
  const recent=()=> (localStorage.getItem(recentKey)??"").split("\n").filter(Boolean);
  if (inflight.has(key)||recent().includes(key)) return;
  inflight.add(key);
  try {
    const state=snapshot??await day();
    if (!enabled(notice.kind)||state.activity==="quiet"||document.fullscreenElement) return;
    if ((notice.kind==="agenda"||notice.kind==="assistant") && (state.paused||!state.enabled)) return;
    await send(notice.title,notice.message);
    localStorage.setItem(recentKey,[...recent(),key].slice(-256).join("\n"));
    localStorage.removeItem("yilian.notice.lastError");
  }catch(error){
    localStorage.setItem("yilian.notice.lastError",String(error));
  }finally{inflight.delete(key);}
}
