import {useEffect,useState} from "react";
import {useNavigate} from "react-router-dom";
import {ArrowUpRight,Check,ChevronRight,Files,GitBranch,MessagesSquare,Search,Users} from "lucide-react";
import {listWorkflows, type Workflow} from "../../api/client";
import {AgentPortrait,members} from "../agents/OfficialTeam";
import "./officialWorkflows.css";

const routes=[
  {id:"react-default",title:"自动分配",owner:"default",icon:MessagesSquare,example:"问问题、安排提醒或打开应用，直接说出目标。",steps:["理解上下文","选择工具","检查结果","回答并跟进"]},
  {id:"research",title:"查证资料",owner:"interaction-research",icon:Search,example:"核对公开资料，保留可预览的来源链接。",steps:["确定范围","查找原文","对照证据","给出来源"]},
  {id:"doc-generate",title:"文档交付",owner:"interaction-creative",icon:Files,example:"根据已有资料制作文档、报告或交互页面。",steps:["读取材料","整理结构","生成文件","回读检查"]},
  {id:"code-review",title:"代码审查",owner:"interaction-development",icon:GitBranch,example:"检查代码变更，给出可复现的风险与修改建议。",steps:["定位改动","检查边界","复核问题","汇总建议"]},
  {id:"multi-agent",title:"团队协作",owner:"interaction-general",icon:Users,example:"复杂问题交给协作组。子代理会有单独的审批与模型用量。",steps:["协调分工","成员复核","比对结论","汇总答案"]},
] as const;

export default function OfficialWorkflows(){
  const [index,select]=useState(0);
  const [items,setItems]=useState<Workflow[]>();
  const [error,failed]=useState(false);
  const [attempt,retry]=useState(0);
  const navigate=useNavigate();
  useEffect(()=>{
    let live=true;
    failed(false);
    void listWorkflows().then(result=>{
      if(!live)return;
      if(result)setItems(result.workflows);else failed(true);
    }).catch(()=>{if(live)failed(true);});
    return ()=>{live=false;};
  },[attempt]);
  const current=routes[index];
  const workflow=items?.find(w=>w.id===current.id&&w.is_builtin);
  const automatic=index===0;
  return <section aria-label="官方默认工作流" className="yl-workflows">
    <header><div><h2>官方工作流</h2><span>自动分配已启用</span></div>
      <p>每轮根据任务选择流程。需要你补充信息或批准时，会停在当前步骤，等你回复后继续。</p>
    </header>
    <div className="yl-workflow-choices" role="group" aria-label="查看默认流程">
      {routes.map(({id,title,icon:Icon},i)=><button key={id} type="button" aria-pressed={index===i}
        onClick={()=>select(i)}><Icon size={16}/>{title}{i===index&&<Check size={14}/>}</button>)}
    </div>
    <div className="yl-workflow-body">
      <div className="yl-workflow-owner">
        <AgentPortrait id={current.owner}/>
        <div><strong>{automatic?"小涟 · 自动选择角色":members.find(person=>person.id===current.owner)?.name+" · "+current.title}</strong><p>{current.example}</p></div>
        <button className="yl-start" type="button" disabled={!automatic&&!workflow}
          onClick={()=>navigate("/chat",{state:automatic?null:{oneTurnWorkflow:{id:current.id,name:current.title}}})}>
          {automatic?"开始对话":"本轮使用"}<ArrowUpRight size={15}/>
        </button>
      </div>
      <ol>{current.steps.map((step,i)=><li key={step}><span>{i+1}</span>{step}{i<3&&<ChevronRight size={14}/>}</li>)}</ol>
      {!automatic&&!workflow&&(error?<p role="alert">读取工作流失败 <button onClick={()=>retry(i=>i+1)}>重试</button></p>
        :<p role="status">{items?"当前档案缺少这个官方流程。":"正在读取可用流程…"}</p>)}
    </div>
  </section>;
}
