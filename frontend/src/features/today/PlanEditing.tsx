import {useEffect, useState} from "react";
import {Pencil, Trash2} from "lucide-react";
import {day, scheduleImpact, type Day, type Edit, type Item} from "./day";
import "./planEditing.css";

export function removalBlock(view:Day,task:Item){
  if(task.goal)return "动态事项可移到明天，或到跟进目标中处理。";
  const dependent=view.plan.items.find(item=>item.after===task.id);
  return dependent?"请先解除「"+dependent.title+"」的前置关系。":"";
}

export function PlanActions({task,view,busy,edit,submit,future=false}:{
  task:Item;view:Day;busy:boolean;edit:()=>void;submit:(input:Edit)=>void;future?:boolean;
}){
  if(task.completed)return null;
  const reason=removalBlock(view,task);
  return <span className="td-edit-controls">
    <button type="button" aria-label={"编辑 "+task.title} title="编辑" disabled={busy} onClick={edit}><Pencil size={14}/>编辑</button>
    <button type="button" aria-label={"移除 "+task.title} title={reason||"移除"} disabled={busy||!!reason}
      onClick={()=>submit({action:future?"remove_upcoming":"remove",id:task.id})}><Trash2 size={14}/>移除</button>
  </span>;
}

interface Preview {key:string; changes?:ReturnType<typeof scheduleImpact>; issue?:string; error?:string}

export function usePlanImpact(view:Day,input:Edit,enabled:boolean){
  const [result,setResult]=useState<Preview>();
  const [retry,again]=useState(0);
  const key=enabled?JSON.stringify({...input,preview:true,revision:view.revision}):"";
  useEffect(()=>{
    if(!key)return;
    let live=true;
    const timer=setTimeout(async()=>{
      const edit=JSON.parse(key) as Edit;
      try{
        const next=await day(edit);
        if(!live)return;
        const id=edit.id||next.plan.items.find(t=>!view.plan.items.some(old=>old.id===t.id))?.id;
        setResult({key,changes:scheduleImpact(view,next,id),
          issue:next.agenda.find(slot=>slot.id===id&&slot.issue)?.issue??undefined});
      }catch(error){
        if(live)setResult({key,error:error instanceof Error?error.message:"无法预览调整"});
      }
    },220);
    return ()=>{live=false;clearTimeout(timer);};
  },[view,key,retry]);
  const current=result?.key===key?result:undefined;
  const changes=current?.changes??[];
  const preview=enabled&&<section className="td-impact" aria-label="保存前预览" aria-live="polite">
    {!current?<span role="status">正在预览排期…</span>:current.error?
      <div role="alert">{current.error} <button type="button" onClick={()=>{setResult(undefined);again(n=>n+1);}}>重新预览</button></div>:
      <>
        <strong>{changes.length?"将调整 "+changes.length+" 项可移动安排":"其他事项的时间保持不变"}</strong>
        {changes.map(row=><div className="td-impact-row" key={row.id}>
          <span>{row.title}</span><span>{row.from} → {row.to}</span>
        </div>)}
        {current.issue&&<div className="td-impact-issue">本项 · {current.issue}</div>}
      </>}
  </section>;
  return {preview,blocked:enabled&&(!current||!!current.error)};
}
