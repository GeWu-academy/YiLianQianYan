import type {Element,ElementContent} from "hast";
import type {ChatOrigin,Day,Item} from "./day";

export interface ChatContext {conversation:string;message:string;created:number;quote?:(text:string)=>void}
export interface Deadline {title:string;raw:string;date:string;before:boolean;conflict:boolean;row:number;detail:string}

const weekdays="日一二三四五六";
const pad=(n:number)=>String(n).padStart(2,"0");
export function localDay(time:number) {
  const d=new Date(time);
  return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
}
export function moveDay(date:string,delta:number) {
  return new Date(Date.parse(date)+delta*86400000).toISOString().slice(0,10);
}
export const daysLeft=(date:string,today:string)=>(Date.parse(date)-Date.parse(today))/86400000;
export function dateLabel(date:string,today:string) {
  if(!date)return "待核对";
  const d=new Date(date);
  return (date.slice(0,4)===today.slice(0,4)?"":d.getUTCFullYear()+"年")+(d.getUTCMonth()+1)+"月"+d.getUTCDate()+"日 周"+weekdays[d.getUTCDay()];
}
export function countdown(date:string,today:string){
  if(!date)return "待确认";
  const diff=daysLeft(date,today);
  return diff<0?"已过 "+(-diff)+" 天":diff===0?"今天":diff===1?"明天":"还剩 "+diff+" 天";
}
export function readDate(raw:string,base:string) {
  const text=raw.normalize("NFKC").replace(/\s/g,"");
  const parts=Array.from(text.matchAll(/(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})(?:日|号)?/g));
  const weekday=/(?:周|星期|礼拜)([日天一二三四五六])/.exec(text);
  const day=weekday?weekdays.indexOf(weekday[1].replace("天","日")):-1;
  let date="";
  if(parts.length===1){
    const [,y,m,d]=parts[0];
    const year=y?Number(y):Number(base.slice(0,4))+(Number(base.slice(5,7))-Number(m)>6?1:0);
    const iso=year+"-"+pad(Number(m))+"-"+pad(Number(d));
    if(Number.isFinite(Date.parse(iso)) && moveDay(iso,0)===iso)date=iso;
  } else if(!parts.length) {
    const relative=["今天","明天","后天"].findIndex(label=>text.includes(label));
    if(relative>=0) date=moveDay(base,relative);
    else if(day>=0 && /(?:本|这|下)(?:周|星期|礼拜)/.test(text)){
      const monday=(new Date(base).getUTCDay()+6)%7;
      date=moveDay(base,(day+6)%7-monday+(text.includes("下")?7:0));
    }
  }
  return {date,before:/(之前|前)$/.test(text)&&!/[时:点]/.test(text),
    conflict:!!date && day>=0 && day!==new Date(date).getUTCDay()};
}
function plain(node:ElementContent):string {
  return node.type==="text"?node.value:node.type==="element"?node.children.map(plain).join(""):"";
}
const elements=(node:Element)=>node.children.filter((n):n is Element=>n.type==="element");
export function deadlines(table:Element,created:number):Deadline[] {
  const blocks=elements(table);
  const header=blocks.find(el=>el.tagName==="thead")?.children.find((n):n is Element=>n.type==="element" && n.tagName==="tr");
  const body=blocks.find(el=>el.tagName==="tbody");
  if(!header||!body)return [];
  const labels=elements(header).map(cell=>plain(cell).trim().replace(/\s/g,""));
  const name=labels.findIndex(value=>/^(?:事项|任务|待办|待办事项|任务名称|事项名称|工作内容|交付物|作业|内容)$/.test(value));
  const due=labels.findIndex(value=>/^(?:截止|截至|截止时间|截止日期|截止日|交付日期|提交时间|期限|DDL|Deadline)$/i.test(value));
  if(name<0||due<0)return [];
  const base=localDay(created<1e11?created*1000:created);
  const rows=elements(body).filter(el=>el.tagName==="tr").map((el,i)=>{
    const cells=elements(el).map(cell=>plain(cell).trim());
    const raw=cells[due]??"";
    const detail=labels.flatMap((key,j)=>j===name||j===due||/^(距今|剩余|剩余天数|倒计时|还有|距截止)$/.test(key)||!cells[j]?[]:[key+" "+cells[j]]).join(" · ");
    return {raw,detail,title:cells[name]??"",row:el.position?.start.offset ?? (table.position?.start.offset??0)+i,...readDate(raw,base)};
  });
  return rows.some(row=>row.date&&row.title)?rows:[];
}

export function sameOrigin(left:ChatOrigin|undefined,right:ChatOrigin) {
  return left?.message_id===right.message_id && left.conversation_id===right.conversation_id && left.row===right.row;
}
export function linkedItem(day:Day,origin:ChatOrigin,title:string,deadline:string):Item|undefined {
  const all=[...day.plan.items,...(day.plan.upcoming??[])];
  return all.find(item=>sameOrigin(item.chat,origin)) ?? all.find(item=>item.chat?.conversation_id===origin.conversation_id &&
    item.title===title && item.deadline===deadline);
}
