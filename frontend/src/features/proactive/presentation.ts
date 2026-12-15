import type {Activity, Goal} from "../../api/proactive";

export const sourceNames = {
  conversation: "对话待办", project: "项目进展", files: "资料整理", review: "回顾旧问题",
  habit: "操作习惯", research: "持续研究", interest: "兴趣发现", software: "软件监管",
};
export const sourceName = (kind: string) => kind === "manual" ? "我的委托"
  : Object.prototype.hasOwnProperty.call(sourceNames, kind) ? sourceNames[kind as keyof typeof sourceNames] : "小涟发现";
export const states = {tracking:"跟进中",reviewed:"已复盘",waiting:"等你回应",done:"已完成",stopped:"已停止"};
export const filters = {active:"跟进中",waiting:"等我处理",closed:"已结束",diary:"日记"};
export type Filter = keyof typeof filters;
export const ended = (goal:Goal) => goal.status==="done" || goal.status==="stopped";

export function selectGoals(goals:Goal[], filter:Filter, query:string) {
  const search=query.trim().toLocaleLowerCase();
  return goals.filter(g => (filter==="closed" ? ended(g) : filter==="waiting" ? g.status==="waiting" : !ended(g))
    && [g.title,g.evidence,g.action,g.review,g.next,sourceName(g.kind)].some(v=>v?.toLocaleLowerCase().includes(search)))
    .sort((a,b)=>Number(b.status==="waiting")-Number(a.status==="waiting") || b.priority-a.priority || b.updated_at-a.updated_at);
}
export function timeline(events:Activity[], query:string) {
  const days=new Map<string,Activity[]>();
  const search=query.trim().toLocaleLowerCase();
  for (const item of [...events].sort((a,b)=>b.at-a.at)) {
    if(![item.title,item.summary].some(v=>v.toLocaleLowerCase().includes(search)))continue;
    const day=new Date(item.at).toLocaleDateString("zh-CN",{year:"numeric",month:"long",day:"numeric"});
    if(!days.has(day)) days.set(day,[]);
    days.get(day)!.push(item);
  }
  return [...days];
}
export function when(timestamp:number, clockOnly=false) {
  const date=new Date(timestamp);
  return (clockOnly || date.toDateString()===new Date().toDateString() ? "" : date.toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"})+" ")
    +date.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false});
}
export function localRoute(route: string | null) {
  if (!route?.startsWith("/") || route.startsWith("//") || route.includes("\\")) return null;
  const url = new URL(route,"https://local.invalid");
  if (url.origin!=="https://local.invalid" || /^\/(floating|api)(\/|$)/.test(url.pathname))return null;
  return url.pathname+url.search+url.hash;
}
