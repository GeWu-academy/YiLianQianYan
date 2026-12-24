import type { Message, ProcessToolCall, ToolCallRecord } from "../../types";
import type { TurnTools } from "../../api/chat";
import { formatToolDisplayName } from "./toolDisplay";

export function describeProgress(tools: ToolCallRecord[], interaction?: TurnTools | null, responding=false) {
  const current = [...tools].reverse().find(t => t.status === "running" || t.verificationStatus === "pending");
  const verified = tools.filter(t => t.status === "success" && t.verificationStatus === "passed").length;
  const returned = tools.filter(t => t.status === "success" && t.verificationStatus !== "failed" && t.verificationStatus !== "pending").length;
  const failed = tools.filter(t => t.approvalStatus !== "rejected" && (t.status === "error" || t.verificationStatus === "failed")).length;
  const lookup=interaction?.reasons?.includes("public_lookup");
  const label = lookup && current?.name==="web_fetch" ? "正在核对来源原文"
    : lookup && current?.name==="ai_search" ? "正在查询公开资料"
    : lookup && !tools.length && !responding ? "正在查找可靠来源"
    : current ? (current.verificationStatus === "pending" ? "正在核对" : "正在") + formatToolDisplayName(current.name)
    : responding ? "正在整理回复"
    : tools.length ? failed ? "正在分析未完成的步骤" : "正在整理工具结果"
    : interaction?.scope === "software_read" ? "正在观察软件窗口"
    : interaction?.scope === "software_control" ? "正在准备软件操作"
    : interaction?.scope === "wechat_draft" ? "正在准备微信草稿"
    : interaction?.scope === "read" ? "正在查阅上下文"
    : interaction?.scope === "work" ? "正在安排执行步骤" : "正在准备回复";
  return { label, verified, returned, failed };
}

// A restored run can contain the entire history. Only project calls owned by
// this user turn, including those after an ask_user exchange.
export function recoveryFor(messages:Message[], userId:string) {
  const start = messages.findIndex(m=>m.id===userId && m.role==="user");
  if (start<0 || messages.slice(start+1).some(m=>m.role==="user")) return;
  const request = messages[start];
  const calls=messages.slice(start+1).flatMap(m=>m.process?.tools ?? []);
  const records=calls.flatMap(call=>call.execution ? [call.execution] : []);
  const counts=describeProgress(records);
  const failed=[...calls].reverse().find(({execution:t}) => t && t.approvalStatus!=="rejected" &&
    (t.status==="error" || t.verificationStatus==="failed"));
  const label=(call: ProcessToolCall)=>formatToolDisplayName(call.name);
  const facts:string[]=[];
  if (counts.verified) facts.push("已验证 "+counts.verified+" 项");
  if (counts.returned>counts.verified) facts.push("已返回、未验证 "+(counts.returned-counts.verified)+" 项");
  if (counts.failed) facts.push("失败 "+counts.failed+" 项");
  const rejected = records.filter(t=>t.approvalStatus==="rejected").length;
  if (rejected) facts.push("已拒绝 "+rejected+" 项");
  const attachments = request.attachments?.length ?? 0;
  if (attachments) facts.push("原附件 "+attachments+" 个");
  const completed = calls.filter(t=>t.execution?.status==="success" && t.execution.verificationStatus==="passed");
  const verified = [...new Set(completed.map(label))].slice(0,4).join("、");
  const draft = [
    "请接着上轮任务继续，先核对已有结果，只处理尚未完成的部分。",
    verified && "已验证的步骤包括"+verified+"，请保留这些成果。",
    failed && "先检查「"+label(failed)+"」没有完成的原因。",
    "如果操作可能已经生效，先查验再决定是否重试。不要重复提交、发送或执行已被拒绝的操作。",
  ].filter(Boolean).join("");
  if (verified) facts[0]+=" · "+verified;
  return {facts,failed:failed ? label(failed) : undefined,draft,request};
}
