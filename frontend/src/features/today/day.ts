import {requestResult} from "../../api/transport";

export interface Preferences {name:string;greeting:boolean;voice:boolean;motion:boolean;start:number;lunch:number;resume:number;end:number;evening:number}
export interface ChatOrigin {conversation_id:string;message_id:string;row:number}
export interface PlanEntry {before?:boolean; chat:ChatOrigin; title:string; planned:string;deadline:string;minutes:number}
export interface Item {
 chat?:ChatOrigin; deadline?:string; deadline_only?:boolean; before?:boolean; reminders?:number[];
 id:string;title:string;minutes:number;at:number|null;due:number|null;after:string|null;split:boolean;
 urgent:boolean;goal:string|null;date:string;completed:string|null;deferred:boolean;actual:number|null;started:number|null;source:string
}
export interface Slot{id:string;start:number|null;end:number|null;issue:string|null}
export interface Summary{date:string;done:number;pending:number;minutes:number}
export interface Day {
 revision:number;date:string;enabled:boolean;paused:boolean;activity:string;preferences:Preferences;
 completed_links?:{chat:ChatOrigin;completed:string}[];
 plan:{items:Item[];upcoming?:Item[];light:boolean;morning:number|null};agenda:Slot[];greeting:string|null;
 message:string;advice:string;reason:string;history:Summary[];undo:boolean;
 studies:{topic:string;goal:string;at:number;conclusion:string;sources:string[];verify:string}[];
 samples:Record<string,number[]>;
}
export type Edit=Partial<Pick<Item,"title"|"minutes"|"at"|"due"|"after"|"split"|"urgent"|"id"|"reminders">>&{action:string;preferences?:Preferences;revision?:number;entries?:PlanEntry[];ids?:string[];planned?:string;deadline?:string;preview?:boolean;keep_schedule?:boolean};
export async function day(input?:Edit){
 const result=await requestResult<Day>(input?"POST":"GET","/api/proactive/day",input,true);
 if(!result.ok)throw new Error(result.error);
 if(!Array.isArray(result.data?.agenda))throw new Error("今日计划尚未载入");
 if(input && !input.preview && input.action!=="greet"){
   window.dispatchEvent(new CustomEvent("yilian:plan-changed",{detail:result.data}));
   if (window.__TAURI_INTERNALS__) {
     const channel=new BroadcastChannel("yilian:plan-updates");
     channel.postMessage("changed");
     channel.close();
   }
 }
 return result.data;
}
export const clock=(value:number)=>[Math.floor(value/60),value%60].map(v=>String(v).padStart(2,"0")).join(":");
export const minutes=(s:string)=>s?Number(s.slice(0,2))*60+Number(s.slice(3,5)):null;
export const orderedReminders=(times?:readonly number[])=>[...new Set(times)].sort((a,b)=>a-b);
export function reminderDraft(values:string[]) {
 const parsed=values.map(minutes).filter((m):m is number=>m!=null);
 const times=orderedReminders(parsed);
 return {times,incomplete:parsed.length!==values.length,duplicate:times.length!==parsed.length};
}
export function scheduleImpact(before:Day,after:Day,editingId?:string){
 const ranges=(view:Day,id:string)=>view.agenda.filter(slot=>slot.id===id).map(slot=>
   slot.start==null||slot.end==null?"待排":clock(slot.start)+"–"+clock(slot.end)).join("、")||"待排";
 return before.plan.items.flatMap(item=>{
   if(item.id===editingId||item.completed||item.deferred||item.at!=null)return [];
   const from=ranges(before,item.id),to=ranges(after,item.id);
   return from===to?[]:[{id:item.id,title:item.title,from,to}];
 });
}
export function category(title:string){
 return /报告|文档|论文/.test(title)?"写作":/测试|开发|代码/.test(title)?"开发":/会议|沟通/.test(title)?"沟通":"其他";
}
export function estimate(samples:Day["samples"],title:string){
 const values=[...(samples[category(title)]??[])].sort((a,b)=>a-b);
 return values.length>=2 ?Math.min(720,Math.ceil(values[Math.floor(values.length/2)]/5)*5):null;
}
export function differences(before:Day,after:Day){
 const changes:string[]=[];
 const label=(slot:Slot)=>slot.start===null?"未排入":clock(slot.start);
 const seen=new Set<string>();
 for(const s of after.agenda){
   if(seen.has(s.id))continue;
   seen.add(s.id);
   const old=before.agenda.find(o=>o.id===s.id);
   if(old && label(old)!==label(s)){
    const title=after.plan.items.find(t=>t.id===s.id)?.title;
    if(title)changes.push(title+"  "+label(old)+" → "+label(s));
   }
 }
 return changes;
}
export function dayGreeting(hour:number){
 return hour<6?"夜深了":hour<11?"早上好":hour<14?"中午好":hour<18?"下午好":"晚上好";
}

export function dayProgress(view: Pick<Day,"plan">) {
  const done = view.plan.items.filter(item => item.completed);
  const deferred = view.plan.items.filter(item => !item.completed && item.deferred);
  const pending = view.plan.items.filter(item => !item.completed && !item.deferred);
  return { done, deferred, pending, total: done.length + pending.length };
}

// The API may split one task over several time slots. The desktop has one checkbox per task.
export function agendaPreview(view: Pick<Day,"plan" | "agenda">) {
  const { done, pending } = dayProgress(view);
  const byId = new Map(pending.map(task => [task.id, task]));
  const preview: { task: Item; slot?: Slot }[] = [];
  for (const slot of view.agenda) {
    const task = byId.get(slot.id);
    if (task) {
      preview.push({ task, slot });
      byId.delete(slot.id);
    }
  }
  if (!pending.length) {
    for (const task of view.plan.upcoming??[]) {
      if(task.deadline_only) preview.push({ task });
      if(preview.length===3)break;
    }
  }
  for (const task of done) preview.push({ task });
  return preview.slice(0, 3);
}

export function recentDays(view: Pick<Day, "date" | "history">) {
  const byDate = new Map(view.history.map(item => [item.date, item]));
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.parse(view.date) - (6 - index) * 86400000).toISOString().slice(0, 10);
    return { date, summary: byDate.get(date) };
  });
}

export function speak(text:string, preferred=localStorage.getItem("today.voice")){
 if(!window.speechSynthesis)return false;
 const available=window.speechSynthesis.getVoices().filter(v=>v.localService&&/^zh/i.test(v.lang));
 const voice=available.find(v=>v.voiceURI===preferred)??available[0];
 if(!voice||window.speechSynthesis.speaking)return false;
 const line=new SpeechSynthesisUtterance(text);line.voice=voice;line.lang=voice.lang;
 window.speechSynthesis.speak(line);return true;
}
