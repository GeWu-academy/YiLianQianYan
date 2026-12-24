import type { ConversationOrigin, ConversationSummary } from "../../types";
import type { ConversationFamily } from "../../features/connectors/messages/messageForest";

export function originLabel(origin?: ConversationOrigin) {
  if (origin?.kind !== "channel") return "桌面";
  return ({onebot11:"QQ",wechat_ilink:"微信",feishu:"飞书"} as Record<string,string>)[origin.provider || ""] || "渠道";
}
export function originDescription(origin?:ConversationOrigin){
  const label=originLabel(origin);
  const name=origin?.channel_name;
  return name?(name.startsWith(label)?name:`${label} · ${name}`):`${label}渠道`;
}
export type HistoryEntry = ConversationSummary & { pathCount: number; waitingId?: string; approvalId?:string; matchId?:string; matchTitle?:string };
export function buildHistoryEntries(rows: ConversationSummary[], families: ConversationFamily[], query = ""): HistoryEntry[] {
  const byId=new Map(rows.map(row=>[row.id,row]));
  const membership=new Map(families.flatMap(f=>f.conversationIds.map(id=>[id,f] as const)));
  const keyword=query.trim().toLocaleLowerCase();
  return rows.filter(row=>!membership.has(row.id)||membership.get(row.id)!.id===row.id).flatMap(row=>{
    const members=membership.get(row.id)?.conversationIds.map(id=>byId.get(id)).filter((x):x is ConversationSummary=>!!x)||[row];
    const matching=keyword?members.filter(member=>{
      if(keyword==="待处理")return member.run_status==="waiting_input"||member.run_status==="waiting_approval";
      if(keyword==="待审批")return member.run_status==="waiting_approval";
      if(keyword==="待回答"||keyword==="等你回答")return member.run_status==="waiting_input";
      const pending=member.run_status==="waiting_input"?"等你回答 待回答 待处理":member.run_status==="waiting_approval"?"待审批 待处理":"";
      return [member.title,originLabel(member.origin),member.origin?.channel_name,pending].join(" ").toLocaleLowerCase().includes(keyword);
    }):members;
    if(!matching.length)return [];
    const waitingId = matching.find(member => member.run_status === "waiting_input")?.id;
    const approvalId = matching.find(member => member.run_status === "waiting_approval")?.id;
    const match=keyword?matching.find(m=>m.id===(waitingId??approvalId))??matching[0]:undefined;
    return [{...row,waitingId,approvalId,matchId:match?.id,matchTitle:match?.title,pathCount:membership.get(row.id)?.conversationIds.length||1,updated_at:Math.max(...members.map(m=>m.updated_at||m.created_at))}];
  }).sort((a,b)=>b.updated_at-a.updated_at);
}
