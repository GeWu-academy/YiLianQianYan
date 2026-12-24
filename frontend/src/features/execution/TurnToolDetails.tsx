import { useState } from "react";
import { Link } from "react-router-dom";
import type { TurnTools } from "../../api/chat";
import { formatToolDisplayName } from "../../components/chat/toolDisplay";

export default function TurnToolDetails({interaction,conversationId}:{interaction:TurnTools;conversationId:string|null}) {
  const [filter,setFilter]=useState("");
  const {available_tools: tools=[],unavailable_tool_reasons: unavailable={},role_label,skill_rule,scope,reasons=[]}=interaction;
  const query=filter.trim().toLowerCase();
  const match=(tool:string)=>(tool+" "+formatToolDisplayName(tool)).toLowerCase().includes(query);
  const matches=tools.filter(match);
  const excluded=Object.keys(unavailable).filter(tool=>!tools.includes(tool) && match(tool));
  function directory(tool?:string) {
    const params=new URLSearchParams({category:"tool"});
    if(conversationId) params.set("conversation",conversationId);
    if(tool) params.set("tool",tool);
    return "/capabilities?"+params.toString();
  }
  const explanation=reasons.includes("skill_tool_unavailable") ? "所选角色或能力组合没有开放本轮需要的技能工具。"
    :reasons.includes("skill_trigger_unavailable") ? "绑定的技能已移除、来源改变或缺少宿主工具。"
    :reasons.includes("skill_skipped") ? "已按你的要求跳过本轮技能。"
    :reasons.includes("skill_trigger_change") ? "本轮用于设置技能规则，保存前需要确认。"
    :reasons.includes("public_lookup") ? "本轮需要查询公开信息。可在回答中查看检索依据和原文链接。"
    :reasons.includes("agenda_after_answer") ? "先等你选择时间，回答后再保存待办。只采用你确认的提醒时间。"
    :reasons.includes("question_first") ? "先等你回答，再继续原任务。需要单独审批的操作仍会请你确认。"
    :reasons.includes("explicit_memory") ? "本轮按你的要求处理记忆。写入后会核对内容、范围和版本，相同偏好不会重复保存。"
    :reasons.includes("manual_chat") ? "聊天模式仅用于交流。需要操作时，请切换到自动或工作模式。"
    :reasons.includes("agenda_write") ? "本轮保存到今日计划，提醒时间以保存后的记录为准。"
    :reasons.includes("desktop_launch") ? tools.includes("open_application")
      ? "本轮要打开本机应用。请在审批时核对应用名称，启动结果以窗口验证为准。"
      : unavailable.open_application || "本轮没有提供打开应用工具。"
    :reasons.includes("skill_only") ? "本轮只查询或加载技能，没有开放写入和执行命令。"
    :scope==="read" ? "本轮为只读查阅，没有开放文件写入和执行命令。"
    :!tools.length ? "本轮直接回答，没有向模型提供工具。"
    : "列表显示本轮开始时提供给模型的工具。实际操作仍需通过权限检查。";
  return <details className="mb-4 rounded-xl border border-[var(--border-soft)] bg-[var(--surface-solid)] p-3 text-xs leading-5" aria-label="本轮工具范围">
    <summary className="cursor-pointer font-medium">本轮工具 · {tools.length} 项{role_label&&` · ${role_label}`}</summary>
    {interaction.workflow_label && <p className="mt-2 break-words">{interaction.workflow_source==="manual"?"本次指定":"自动分配"} · {interaction.workflow_label}</p>}
    {skill_rule && <p className="mt-2 break-words">匹配规则 · {skill_rule}</p>}
    <p className="mt-2 text-[var(--text-secondary)]">{explanation}</p>
    <div className="mt-2 flex flex-wrap gap-x-3 text-[var(--accent-primary)]">
      <Link to={directory()}>工具目录与权限</Link>
      <Link to="/capabilities?category=harness">查看能力组合</Link>
    </div>
    {(tools.length>0 || Object.keys(unavailable).length>0) && <>
      <input type="search" aria-label="查找本轮工具" className="settings-text-input my-2 w-full" placeholder="搜索名称或工具 ID" value={filter} onChange={e=>setFilter(e.target.value)}/>
      <ul className="space-y-1">
        {matches.map(tool=><li key={tool}><Link className="flex flex-wrap justify-between gap-x-3 break-all hover:underline" to={directory(tool)}><span>{formatToolDisplayName(tool)}</span><code className="text-[var(--text-muted)]">{tool}</code></Link></li>)}
      </ul>
      {excluded.length>0 && <details key={query ? "search" : "all"} open={!!query} className="mt-2">
        <summary className="cursor-pointer">本轮未提供 · {excluded.length} 项</summary>
        <ul className="mt-1 space-y-2">
          {excluded.map(tool=><li key={tool}>
            <Link className="break-all text-[var(--accent-primary)] hover:underline" to={directory(tool)}>{formatToolDisplayName(tool)} · 查看权限</Link>
            <p className="break-words text-[var(--text-secondary)]">{unavailable[tool]}</p>
          </li>)}
        </ul>
      </details>}
      {!matches.length && !excluded.length && <p>本轮清单未匹配到工具，可到工具目录查找。</p>}
    </>}
  </details>;
}
