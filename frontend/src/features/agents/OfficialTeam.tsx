import {useEffect,useRef,useState} from "react";
import {ArrowUpRight, Check, Plus} from "lucide-react";
import {useNavigate} from "react-router-dom";
import {getResourceContent} from "../../api/resources";
import {listTools, type RuntimeTool} from "../../api/system";
import type {AgentDefinition,AgentTeam} from "../../api/tasks";
import "./officialTeam.css";

export const teamId="official-yilian";
export const members=[
  {id:"interaction-general",name:"小涟",job:"协调任务",specialty:"拆解请求、协调成员、交付结果"},
  {id:"interaction-research",name:"知澜",job:"研究分析",specialty:"查找原文、交叉核实、标注来源"},
  {id:"interaction-creative",name:"墨绫",job:"内容创作",specialty:"写作、改稿和可交互页面"},
  {id:"interaction-development",name:"星枢",job:"软件开发",specialty:"定位问题、实现修改和验证"},
] as const;
export function portraitIndex(id:string){
  const index=members.findIndex(m=>m.id===id);
  if(index>=0)return index;
  let hash=0;
  for(const t of id)hash=(hash*31+t.charCodeAt(0))>>>0;
  return hash%4;
}
let atlas:HTMLImageElement|undefined;
export function AgentPortrait({id,resourceId}:{id:string;resourceId?:string|null}){
  const [image,assign]=useState<{id:string;src:string}>();
  useEffect(()=>{
    if(!resourceId)return;
    const controller=new AbortController();
    let url="";
    void getResourceContent(resourceId,controller.signal).then(blob=>{
      if(controller.signal.aborted||!/^image\/(?:png|jpeg|gif|webp)/.test(blob.type))return;
      url=URL.createObjectURL(blob);
      assign({id:resourceId,src:url});
    }).catch(()=>{});
    return ()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[resourceId]);
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const node=canvas.current;
    if(!node||id==="default")return;
    if(!atlas){atlas=new Image();atlas.src="/official-team.png";}
    const source=atlas;
    const draw=()=>{
      const ctx=node.getContext("2d");
      if(!ctx||!source.naturalWidth)return;
      const index=portraitIndex(id);
      const width=source.naturalWidth/2,height=source.naturalHeight/2;
      ctx.clearRect(0,0,128,128);ctx.imageSmoothingQuality="high";
      ctx.drawImage(source,index%2*width,Math.floor(index/2)*height,width,height,0,0,128,128);
      node.dataset.ready="true";
    };
    if(source.complete)draw();else source.addEventListener("load",draw);
    return ()=>source.removeEventListener("load",draw);
  },[id,resourceId,image]);
  if(resourceId&&image?.id===resourceId)return <img className="yl-portrait" data-ready alt="" src={image.src} onError={()=>assign(undefined)}/>;
  return id==="default"?<span className="yl-portrait" data-member="main" aria-hidden="true"/>:
    <canvas ref={canvas} className="yl-portrait" data-member={portraitIndex(id)} aria-hidden="true" width={128} height={128}/>;
}
export function TeamCard({team,agents,select}:{team:AgentTeam;agents:AgentDefinition[];select:(id:string)=>void}){
  const navigate=useNavigate();
  const people=[team.coordinator_agent_id,...team.member_agent_ids].map(id=>agents.find(a=>a.id===id));
  return <section className="yl-team" aria-label="官方智能体团队">
    <div><strong>{team.name}</strong><span>官方团队</span></div>
    <div className="yl-members">
      {people.map((agent,i)=>{
        const role=members.find(m=>m.id===agent?.id);
        return <button key={agent?.id??i} type="button" disabled={!agent?.enabled}
          title={role?.specialty??agent?.description} onClick={()=>agent&&select(agent.id)}>
          <AgentPortrait id={agent?.id??"default"} resourceId={agent?.persona_enabled?agent.persona?.avatar_resource_id:undefined}/><strong>{role?.name??agent?.name??"未启用"}</strong>
          <small>{role?.job??agent?.name}</small>
        </button>;
      })}
    </div>
    <p>协调员邀请一位匹配的成员独立复核，再整理答案。委派沿用你的审批规则，可能增加模型用量。</p>
    <button type="button" className="yl-start" disabled={!people[0]?.enabled||!people.slice(1).some(a=>a?.enabled)}
      onClick={()=>navigate("/chat",{state:{oneTurnWorkflow:{id:"multi-agent",name:team.name}}})}>请团队回答一次 <ArrowUpRight size={15}/></button>
  </section>;
}

const groups=[
  ["对话与计划",["ask_user","schedule_todo","write_todos"]],
  ["公开资料与预览",["ai_search","web_fetch","open_url"]],
  ["读取工作区",["read_file","glob","grep","list_skills","load_skill"]],
  ["创建和编辑文件",["write_file","edit_file","create_document"]],
  ["图片理解与生成",["vision_analysis","image_generation"]],
  ["记忆管理",["save_memory","update_memory"]],
  ["应用和屏幕",["open_application","screenshot"]],
] as const;

export function AgentToolPicker({value,onChange}:{value:string[];onChange:(tools:string[])=>void}){
  const [tools,setTools]=useState<RuntimeTool[]>();
  const [failure,setFailure]=useState("");
  useEffect(()=>{
    let live=true;
    void listTools().then(result=>{if(live)result.ok?setTools(result.data):setFailure(result.error);})
      .catch(()=>{if(live)setFailure("当前工具目录读取失败");});
    return ()=>{live=false;};
  },[]);
  return <section className="yl-tool-picker" aria-label="角色可用工具">
    <strong>角色工具范围 · {value.length}</strong>
    <p>不选时仅回答问题。已选工具仍受任务范围和权限约束。提问、日程、记忆更新和生成附件按需提供。</p>
    {failure?<p role="alert">{failure}</p>:!tools?<p role="status">正在读取工具目录…</p>:groups.map(([label,names])=>{
      const available=names.filter(n=>tools.some(t=>t.name===n)||["ask_user","schedule_todo","update_memory","create_document"].includes(n));
      const selected=available.length>0&&available.every(n=>value.includes(n));
      const Icon=selected?Check:Plus;
      return <button key={label} type="button" disabled={!available.length} aria-pressed={selected} title={available.join("、")}
        onClick={()=>onChange(selected?value.filter(n=>!available.some(t=>t===n)):[...new Set([...value,...available])])}>
        <Icon size={14}/>{label}
      </button>;
    })}
  </section>;
}
