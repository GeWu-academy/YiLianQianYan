import {requestResult} from "../../api/transport";

export interface Preferences {name:string;greeting:boolean;voice:boolean;motion:boolean;start:number;lunch:number;resume:number;end:number;evening:number}
export interface Item {
 id:string;title:string;minutes:number;at:number|null;due:number|null;after:string|null;split:boolean;
 urgent:boolean;goal:string|null;date:string;completed:string|null;deferred:boolean;actual:number|null;started:number|null;source:string
}
export interface Slot{id:string;start:number|null;end:number|null;issue:string|null}
export interface Summary{date:string;done:number;pending:number;minutes:number}
export interface Day {
 revision:number;date:string;enabled:boolean;paused:boolean;activity:string;preferences:Preferences;
 plan:{items:Item[];light:boolean;morning:number|null};agenda:Slot[];greeting:string|null;
 message:string;advice:string;reason:string;history:Summary[];undo:boolean;
 studies:{topic:string;goal:string;at:number;conclusion:string;sources:string[];verify:string}[];
 samples:Record<string,number[]>;
}
export type Edit=Partial<Pick<Item,"title"|"minutes"|"at"|"due"|"after"|"split"|"urgent"|"id">>&{action:string;preferences?:Preferences;revision?:number};
export async function day(input?:Edit){
 const result=await requestResult<Day>(input?"POST":"GET","/api/proactive/day",input,true);
 if(!result.ok)throw new Error(result.error);
 if(!Array.isArray(result.data?.agenda))throw new Error("今日计划尚未载入");
 return result.data;
}
export const clock=(value:number)=>[Math.floor(value/60),value%60].map(v=>String(v).padStart(2,"0")).join(":");
export const minutes=(s:string)=>s?Number(s.slice(0,2))*60+Number(s.slice(3,5)):null;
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
export function speak(text:string, preferred=localStorage.getItem("today.voice")){
 if(!window.speechSynthesis)return false;
 const available=window.speechSynthesis.getVoices().filter(v=>v.localService&&/^zh/i.test(v.lang));
 const voice=available.find(v=>v.voiceURI===preferred)??available[0];
 if(!voice||window.speechSynthesis.speaking)return false;
 const line=new SpeechSynthesisUtterance(text);line.voice=voice;line.lang=voice.lang;
 window.speechSynthesis.speak(line);return true;
}
