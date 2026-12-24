import "./skillTriggers.css";
import { useEffect, useState } from "react";
import { ChevronDown, Play, Plus, Check } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "../../components/ui";
import { listAgents, type AgentDefinition } from "../../api/tasks";
import { previewSkillTrigger, type SkillTrigger, type TriggerPreview } from "../../api/plugins";

const resultTitles = {
  ready: "可以加载", approval: "等待确认", denied: "权限已禁止",
  unavailable: "工具未开放", no_match: "未触发",
};

export default function SkillTriggers({name, scenes, ready}:{
  name:string; scenes:SkillTrigger[]; ready:boolean;
}) {
  const navigate=useNavigate();
  const [open,setOpen]=useState(false);
  const [agents,setAgents]=useState<AgentDefinition[]>([]);
  const [rolesError,setRolesError]=useState("");
  const [keyword,setKeyword]=useState("");
  const [example,setExample]=useState("");
  const [mode,setMode]=useState("auto");
  const [agent,setAgent]=useState("");
  const [preview,setPreview]=useState<TriggerPreview|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const phrase=keyword.trim().replace(/\s+/g," ");
  const active=scenes.filter(row=>row.active);
  const exists=active.some(row=>row.keyword===phrase.toLowerCase());
  const invalid=phrase && (Array.from(phrase).length<2 || /[「」“”"]/.test(phrase) || !/[\p{L}\p{N}]/u.test(phrase));
  const issue=invalid?"请填写至少两个字符，不含引号。":exists?"这条短语已启用。":"";
  useEffect(()=>{
    if(!open)return;
    let live=true;
    void listAgents().then(result=>{
      if(!live)return;
      if(result.ok){setAgents(result.data.filter(row=>row.enabled));setRolesError("");}
      else setRolesError(result.error);
    }).catch(cause=>{if(live)setRolesError(String(cause));});
    return ()=>{live=false;};
  },[open]);
  function reset(){setPreview(null);setError("");}
  function request(label:string, enabled:boolean){
    const suggestedText=`请${enabled?"启用":"关闭"}全局规则，${label}时自动加载技能「${name}」。`;
    navigate("/chat",{state:{suggestedText}});
  }
  async function test(){
    const message=example.trim()||phrase;
    if(!message||busy||invalid)return;
    reset();setBusy(true);
    try{
      const result=await previewSkillTrigger({message,workspace_mode:mode,agent_id:agent||undefined,
        draft:phrase&&!exists?{keyword:phrase,name}:undefined});
      if(result.ok)setPreview(result.data);
      else setError(result.error);
    }catch(cause){setError(String(cause));}finally{setBusy(false);}
  }
  return <details className="skill-triggers" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><span>自动触发 · {active.map(row=>row.label).join("、") || "未设置"}</span><ChevronDown size={16} aria-hidden="true"/></summary>
    <div className="skill-trigger-body">
      <p>每条规则对应一个技能。申请后会填好对话草稿，发送并确认后对当前档案生效。</p>
      <div className="skill-trigger-list">
        {scenes.map(scene=><div key={scene.id} className="skill-trigger-row" data-active={scene.active}>
          <div><strong>{scene.label}</strong><small>{scene.active?"已启用":scene.current?`当前使用 ${scene.current}`:"尚未绑定"}</small></div>
          <Button size="sm" variant={scene.active?"secondary":"ghost"} disabled={!scene.active&&!ready}
            aria-label={`${scene.active?"关闭":"设置"}${scene.label}自动触发`} onClick={()=>request(scene.label,!scene.active)}>
            {scene.active?"申请关闭":scene.current?"申请替换":"申请启用"}
          </Button>
        </div>)}
      </div>
      <div className="skill-trigger-field">
        <label>自定义短语
          <input className="settings-text-input" aria-label="触发短语" maxLength={64} disabled={busy||!ready}
            placeholder="例如，项目复盘" value={keyword} onChange={e=>{reset();setKeyword(e.target.value);}}/>
        </label>
        <Button size="sm" variant="secondary" disabled={!ready||!phrase||!!issue||busy} onClick={()=>request(`消息包含「${phrase}」`,true)}>
          <Plus size={14} aria-hidden="true"/>{preview?.previous&&preview.previous!==name?"申请替换":"申请添加"}
        </Button>
      </div>
      <small>{issue||"忽略英文大小写和多余空格。多条短语同时命中时，优先使用较长的一条。"}</small>
      <form className="skill-trigger-test" onSubmit={e=>{e.preventDefault();void test();}}>
        <div className="skill-trigger-field">
          <label>试匹配
            <input className="settings-text-input" aria-label="试匹配消息" value={example} disabled={busy}
              onChange={e=>{reset();setExample(e.target.value);}} placeholder={phrase||"输入一句话，看看会触发哪个技能"}/>
          </label>
          <Button size="sm" type="submit" disabled={busy||!!invalid||!(example.trim()||phrase)}><Play size={13} aria-hidden="true"/>{busy?"检查中…":"试匹配"}</Button>
        </div>
        <div className="skill-trigger-selects">
          <select className="settings-select" value={mode} aria-label="试匹配模式" disabled={busy} onChange={e=>{reset();setMode(e.target.value);}}>
            <option value="auto">自动模式</option><option value="chat">聊天模式</option>
            <option value="work">工作模式</option><option value="create">创造模式</option>
          </select>
          <select className="settings-select" value={agent} aria-label="试匹配角色" disabled={busy} onChange={e=>{reset();setAgent(e.target.value);}}>
            <option value="">自动选择角色</option>
            {agents.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
        <small>{phrase&&!exists?"本次包含未保存的短语。":""}按新对话检查，不发送消息，也不运行技能。</small>
        {(rolesError||error)&&<p role="alert" className="text-[var(--danger)]">{error||rolesError}</p>}
        {preview&&<div className="skill-trigger-result" role="status" data-state={preview.status}>
          <strong>{preview.status==="ready"&&<Check size={15} aria-hidden="true"/>}{resultTitles[preview.status]}{preview.name&&` · ${preview.name}`}</strong>
          <p>{[preview.role,preview.matched].filter(Boolean).join(" · ")}</p>
          <p>{preview.reason}</p>
          {preview.previous&&preview.previous!==name&&<p>保存后会替换「{preview.previous}」的这条短语。</p>}
        </div>}
      </form>
    </div>
  </details>;
}