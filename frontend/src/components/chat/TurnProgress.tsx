import { ChevronRight, LoaderCircle, ShieldCheck } from "lucide-react";
import type { TurnTools } from "../../api/chat";
import type { ToolCallRecord } from "../../types";
import {AgentPortrait,members} from "../../features/agents/OfficialTeam";
import { describeProgress } from "./turnGuide";
import "./turnGuide.css";

export default function TurnProgress({tools,interaction,responding,open}:{
  tools:ToolCallRecord[];interaction?:TurnTools|null;responding:boolean;open:()=>void;
}) {
  const progress = describeProgress(tools,interaction,responding);
  const count=interaction?.available_tools?.length;
  const running=tools.find(call=>call.status==="running"&&call.name.startsWith("subagent_interaction_"));
  const role=running?.name.slice("subagent_".length).replace(/_/g,"-")||interaction?.agent_id;
  const member=members.find(m=>m.id===role);
  const problem = interaction?.reasons?.some(reason=>["skill_trigger_unavailable","skill_tool_unavailable"].includes(reason));
  return <div className="turn-progress">
    <span role="status">{member?<AgentPortrait id={member.id}/>:<LoaderCircle size={15} aria-hidden="true"/>}{progress.label}</span>
    {problem ? <span className="turn-scope-warning">本轮无法使用所选技能</span>
      : interaction?.scope==="read" && <span className="turn-proof">只读</span>}
    {progress.verified>0 && <span className="turn-proof"><ShieldCheck size={14}/>已验证 {progress.verified} 项</span>}
    <button type="button" onClick={open} title={interaction?.role_label ? interaction.role_label+" · 查看执行过程和工具范围" : "展开执行过程和本轮工具范围"}>
      {count===undefined ? "执行详情" : count ? "本轮工具 "+count+" 项" : "本轮无工具"}<ChevronRight size={14}/>
    </button>
  </div>;
}
