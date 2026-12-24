import { create } from "zustand";
import { getLlmUsage } from "../../api/system";
import type { LlmUsageReport } from "../../types";
import { localDateInput, usageQuery } from "./usageRange";

export function recentDays(count:number, today = new Date()) {
  const start = new Date(today);
  start.setDate(start.getDate() - count + 1);
  return {from:localDateInput(start),to:localDateInput(today)};
}
interface MonitorState {
  from:string; to:string; modelId:string; days:number|null;
  report:LlmUsageReport|null; error:string; busy:boolean; refreshedAt:number|null;
  setFilter:(key:"from"|"to"|"modelId",value:string)=>void;
  selectRange:(days:number)=>void;
  reset:()=>void;
  refresh:()=>Promise<void>;
}
let requestVersion=0;
const blank = {report:null, error:"", busy:false, refreshedAt:null};
export const useMonitorStore=create<MonitorState>((set,get)=>({
  ...recentDays(7),days:7, modelId:"", ...blank,
  setFilter:(key,value)=>{
    if (get()[key]===value) return;
    requestVersion++;
    set({...blank,[key]:value,days:key==="modelId"?get().days:null});
  },
  selectRange:days=>{
    requestVersion++;
    set({...recentDays(days),...blank,days});
    void get().refresh();
  },
  reset:()=>{requestVersion++;set({...recentDays(7),...blank,days:7,modelId:""});},
  refresh:async()=>{
    if(get().busy)return;
    const {from,to,modelId,days}=get();
    const range=days ? recentDays(days) : {from,to};
    const version=++requestVersion;
    set(range.to!==to?{...range,...blank,busy:true}:{busy:true});
    try {
      const report=await getLlmUsage(usageQuery(range.from,range.to,modelId));
      if(!report)throw new Error("暂时无法读取用量。");
      if(version===requestVersion)set({report,refreshedAt:Date.now(),error:""});
    } catch(cause) {
      if(version===requestVersion)set({error:cause instanceof Error?cause.message:String(cause)});
    } finally {
      if(version===requestVersion)set({busy:false});
    }
  }
}));
