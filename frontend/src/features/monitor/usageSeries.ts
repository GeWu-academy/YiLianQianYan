import type { LlmUsageReport } from "../../types";
import {localDateInput} from "./usageRange";

export function usageSeries(report:LlmUsageReport,from:string,to:string){
  const cursor=new Date(from+"T00:00:00");
  const end=new Date(to+"T00:00:00");
  const days:string[]=[];
  while(cursor<=end && days.length<366){
    days.push(localDateInput(cursor));
    cursor.setDate(cursor.getDate()+1);
  }
  const recorded=new Map(report.days.map(day=>[day.date,day]));
  const size=Math.max(1,Math.ceil(days.length/30));
  return days.filter((_,i)=>i%size===0).map((date,i)=>{
    const dates=days.slice(i*size,(i+1)*size);
    const rows=dates.flatMap(key=>recorded.get(key)??[]);
    return {date,through:dates[dates.length-1],reported:rows.length>0,
      input:rows.reduce((n,d)=>n+d.prompt_tokens,0),output:rows.reduce((n,d)=>n+d.completion_tokens,0),
      total:rows.reduce((n,d)=>n+d.total_tokens,0)};
  });
}

export function distribution(report:LlmUsageReport) {
  const ranked=report.models.filter(row=>row.total_tokens>0).sort((a,b)=>b.total_tokens-a.total_tokens);
  const groups=ranked.slice(0,3).map(row=>({name:row.model||row.model_id,amount:row.total_tokens}));
  if (ranked.length>3) groups.push({name:"其他模型",amount:ranked.slice(3).reduce((n,row)=>n+row.total_tokens,0)});
  return groups.map(group=>({...group,percent:group.amount*100/report.total_tokens}));
}
