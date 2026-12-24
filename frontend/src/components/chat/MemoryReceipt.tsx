import { BookOpenCheck, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import type { ProcessToolCall } from "../../types";

const saved = /^(?:已保存为(当前档案|本对话|本工作空间)记忆|(当前档案|本对话|本工作空间)已有相同记忆，未重复保存)$/;
const actions = new Map([
  ["已纠正原记忆", { detail:"已纠正", label:"查看纠正记录" }],
  ["已撤回原记忆", { detail:"已撤回", label:"查看撤回记录" }],
]);

function receipt(call:ProcessToolCall) {
  const record=call.execution;
  if(!record || record.toolCallId!==call.toolCallId || record.name!==call.name ||
    record.status!=="success" || record.verificationStatus!=="passed" ||
    (record.approvalStatus && !["approved","not_required"].includes(record.approvalStatus)))return;
  // Only the exact tool receipt can identify a memory. User text and model
  // summaries can mention records that were never written.
  const matched=/^(.+?)（ID：([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})）$/i.exec((record.result || call.result || "").trim());
  if(!matched)return;
  const [,message,id]=matched;
  if(call.name==="save_memory"){
    const scope=saved.exec(message);
    if(scope)return {id,detail:scope[1]||scope[2],label:"查看记忆"};
  }
  if(call.name==="update_memory"){
    const action=actions.get(message);
    if(action)return {id,...action};
  }
}

export default function MemoryReceipt({calls}:{calls:ProcessToolCall[]}) {
  const links=new Map<string, NonNullable<ReturnType<typeof receipt>>>();
  for(const call of calls){
    const link=receipt(call);
    if(link)links.set(link.id,link);
  }
  if(!links.size)return null;
  return <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="记忆记录">
    {Array.from(links.values(),({id,detail,label},index)=>
      <Link key={id} to={`/memory?record=${encodeURIComponent(id)}`} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-sm text-[var(--accent-soft-fg)] hover:underline focus-visible:outline-2">
        <BookOpenCheck size={15} aria-hidden/>{label}{links.size>1&&(" "+(index+1))}
        {label==="查看记忆"&&<span className="text-xs">· {detail}</span>}<ChevronRight size={14} aria-hidden/>
      </Link>)}
  </div>;
}
