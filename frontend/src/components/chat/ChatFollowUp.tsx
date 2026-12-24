import {useEffect,useState} from "react";
import {useNavigate} from "react-router-dom";
import {getProactive,updateProactive,type ProactiveInput} from "../../api/proactive";
import {listWorkspaces,type Workspace} from "../../api/workspaces";
import {requestResult} from "../../core/api/http";
import type {Message} from "../../types";
import {CreateDialog} from "../../features/proactive/Dialogs";
import {Button,Modal,showToast} from "../ui";
import "../../features/proactive/proactive.css";

export default function ChatFollowUp({conversation,message,close}:{
  conversation:string; message:Message; close:()=>void;
}) {
  const go=useNavigate();
  const [context,setContext]=useState<{spaces:Workspace[];workspaceId:string;enabled:boolean}>();
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  const [refresh,reload]=useState(0);
  useEffect(()=>{
    let current=true;
    setError("");
    void Promise.all([
      requestResult<{workspace_id:string|null}>("GET","/api/conversations/"+encodeURIComponent(conversation)+"/workspace"),
      listWorkspaces(),getProactive(),
    ]).then(([binding,workspaces,view])=>{
      if(!current)return;
      if(!binding.ok)throw new Error(binding.error);
      if(!workspaces.ok)throw new Error(workspaces.error);
      const workspaceId=binding.data.workspace_id ?? "";
      const spaces=workspaces.data.filter(space=>space.id===workspaceId && space.status==="active");
      if(workspaceId && !spaces.length)throw new Error("当前空间已不可用，请先核对这段对话的关联空间。");
      setContext({spaces,workspaceId,enabled:view.settings.enabled&&!view.settings.paused});
    }).catch(e=>{if(current)setError(String(e instanceof Error?e.message:e));});
    return ()=>{current=false;};
  },[conversation,refresh]);
  if(!context)return <Modal open title="交给小涟" size="sm" onClose={close}>
    {error?<p role="alert">{error} <Button variant="secondary" onClick={()=>reload(n=>n+1)}>重试</Button></p>:<p role="status">正在核对对话和所属空间…</p>}
  </Modal>;
  async function submit(input: ProactiveInput) {
    if(input.action!=="create"||saving)return;
    setSaving(true);setError("");
    try{
      const next=await updateProactive({...input,source:{conversation_id:conversation,message_id:message.id}});
      const created=next.goals.find(g=>g.kind==="manual"&&g.title===input.title&&
        (g.workspace_id??"")===(input.workspace_id??"")&&g.route==="/chat/"+conversation+"?message="+message.id);
      if(!created)throw new Error("暂未确认跟进记录，请在动态中核对。");
      close();
      showToast(next.settings.enabled&&!next.settings.paused?"已交给小涟跟进":"已记录目标，主动助手未运行","success",6000,{
        label:"查看跟进",onClick:()=>go("/proactive?goal="+encodeURIComponent(created.id)),
      });
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setSaving(false);}
  }
  const title=Array.from(message.content.trim().replace(/\s+/g," ")).slice(0,120).join("");
  return <CreateDialog busy={saving} submit={submit} close={close} error={error} workspaces={context.spaces}
    spaceError="" source={{title,workspaceId:context.workspaceId,enabled:context.enabled}}/>;
}
