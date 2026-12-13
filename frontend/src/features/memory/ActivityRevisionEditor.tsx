import {useEffect,useState} from "react";
import {Button,Textarea} from "../../components/ui";
import {getActivityRevisions,reviseActivity,type ActivityRevision} from "../../api/memory";

export default function ActivityRevisionEditor({id,selected,onSaved}:{id:string;selected?:number;onSaved:()=>void}){
  const [versions,setVersions]=useState<ActivityRevision[]>([]);
  const [revision,setRevision]=useState(selected);
  const [draft,setDraft]=useState<string|null>(null);
  const [attempt,retry]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;setError("");
    getActivityRevisions(id).then(rows=>{if(active)setVersions(rows);}).catch(cause=>{if(active)setError(String(cause));});
    return ()=>{active=false;};
  },[id,attempt]);
  const head=versions[0];
  const chosen=versions.find(v=>v.revision===revision)??head;
  async function save(){
    if(!head||draft===null)return;
    setBusy(true);setError("");
    try{
      const result=await reviseActivity(id,head.revision,draft);
      setRevision(result.revision);setDraft(null);retry(n=>n+1);onSaved();
    }catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  return <div className="memory-activity-detail">
    {error&&<p role="alert">{error} <Button size="sm" variant="ghost" onClick={()=>retry(n=>n+1)}>重新读取版本</Button></p>}
    {!chosen&&!error&&<p role="status">正在读取记录版本…</p>}
    {chosen&&head&&<><label>记录版本 <select value={chosen.revision} disabled={draft!==null} onChange={e=>setRevision(Number(e.target.value))}>
      {versions.map(v=><option key={v.revision} value={v.revision}>V{v.revision} · {new Date(v.recorded_at).toLocaleString()}</option>)}
    </select></label>
    {draft===null?<><p>{chosen.content}</p><Button size="sm" variant="secondary" onClick={()=>{setRevision(head.revision);setDraft(head.content);}}>修订当前摘录</Button></>:<>
      <Textarea label="修订底层摘录" value={draft} maxLength={2000} rows={5} onChange={e=>setDraft(e.target.value)}/>
      <div className="flex gap-2"><Button size="sm" disabled={!draft.trim()||busy} onClick={()=>void save()}>保存新版本</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setDraft(null)}>取消</Button></div></>}
    </>}
  </div>;
}
