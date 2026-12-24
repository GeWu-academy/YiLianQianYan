import {useEffect,useState,type ReactNode} from "react";
import {Link} from "react-router-dom";
import {Link2} from "lucide-react";
import type {MemoryRecord} from "../../api/memory";
import {readMemoryGraph,type MemoryGraphSnapshot} from "./memoryGraphApi";
import "./memoryTimeline.css";

export function promotionLabel(memory:MemoryRecord){
  if(!memory.metadata)return "";
  try {
    const source=JSON.parse(memory.metadata)?.promotion;
    if(memory.source==="manual"&&source==="reviewed_recent")return "近期提炼 · 已确认";
    if(memory.source!=="auto")return "";
    if(source==="repeated_fact")return "重复事实 · 自动保存";
    return source==="explicit"?"按要求记住":source==="repeated_preference"?"重复偏好 · 自动保存":"";
  }catch{return ""}
}
export function timelineDays(items:MemoryRecord[]){
  const groups=new Map<string,MemoryRecord[]>();
  for(const item of [...items].sort((a,b)=>b.updated_at-a.updated_at)){
    const date=new Date(item.updated_at).toLocaleDateString("zh-CN",{year:"numeric",month:"long",day:"numeric"});
    if(!groups.has(date))groups.set(date,[]);
    groups.get(date)!.push(item);
  }
  return [...groups];
}
export function MemoryTimeline({items,children}:{items:MemoryRecord[];children:(record:MemoryRecord)=>ReactNode}){
  return <div className="memory-timeline">{timelineDays(items).map(([day,rows])=>
   <section key={day}><h3>{day}<span>{rows.length} 条</span></h3>
    {rows.map(item=><div className="memory-timeline-item" key={item.id}>
      <time dateTime={new Date(item.updated_at).toISOString()}>{new Date(item.updated_at).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false})}</time>
      {children(item)}
    </div>)}
   </section>)}</div>;
}

export function relatedMemories(snapshot:MemoryGraphSnapshot,id:string){
  const records=new Map(snapshot.memories.map(item=>[item.id,item]));
  return snapshot.relations.flatMap(rel=>{
    if(rel.status!=="confirmed")return [];
    const other=rel.source_memory_id===id ? rel.target_memory_id : rel.target_memory_id===id ? rel.source_memory_id : "";
    const memory=records.get(other);
    return memory?[{id:rel.id,label:rel.label,memory}]:[];
  });
}

export function MemoryConnections({id}:{id:string}){
  const [data,setData]=useState<MemoryGraphSnapshot>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    let active=true;
    readMemoryGraph({}).then(result=>{if(active)setData(result);},()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[id]);
  const links=data?relatedMemories(data,id):[];
  return <section className="memory-linked" aria-label="相关记忆">
    <h3><Link2 size={15}/>相关记忆</h3>
    {links.map(({id,label,memory})=><Link key={id} to={"?record="+encodeURIComponent(memory.id)}>
      <strong>{label}</strong><span>{memory.content}</span></Link>)}
    {!links.length&&<p>{error?"关联暂时无法读取":!data?"正在读取关联…":"当前图谱中没有已确认的关联"}</p>}
    {data?.next_offset!=null&&<p>这里只展示当前图谱返回的关联。</p>}
  </section>;
}
