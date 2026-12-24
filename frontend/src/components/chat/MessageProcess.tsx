import type { ConversationProcess } from "../../types";
import { useContext, useEffect, useState } from "react";
import { ProcessDisplay } from "./ProcessDisplay";
import ToolCallCard from "./ToolCallCard";
import { formatToolDisplayName } from "./toolDisplay";
import { wechatOutcome } from "../../features/software/wechatAction";
import "./chatProcess.css";

export default function MessageProcess({ process, streaming = false, answer="" }: { process?: ConversationProcess; streaming?: boolean; answer?:string }) {
  const outcomes = process?.tools.map(tool => wechatOutcome(tool.execution ?? tool)) ?? [];
  const rejectedCount = process?.tools.filter(tool=>tool.execution?.approvalStatus==="rejected").length ?? 0;
  const failedCount = process?.tools.filter((tool, index) => tool.execution?.approvalStatus !== "rejected" &&
    (outcomes[index] ? outcomes[index]?.state === "failed" :
    tool.execution?.status === "error" || tool.execution?.verificationStatus === "failed")).length ?? 0;
  const labels = Array.from(new Set(outcomes.flatMap(outcome => outcome ? [outcome.title] : [])));
  const calls=process?.tools??[];
  // Preserve the failed search in the trace, but don't open an error panel
  // over a completed lookup that cites the document actually read afterwards.
  const recovered=!streaming && !rejectedCount && failedCount===1 && calls[0]?.name==="ai_search" &&
    calls[0].execution?.status==="error" && calls.slice(1).some(tool=>{
      if(tool.name!=="web_fetch"||tool.execution?.status!=="success"||tool.execution.verificationStatus!=="passed")return false;
      const url=tool.execution.args?.url??tool.args?.url;
      return typeof url==="string"&&url.startsWith("https://")&&answer.includes("]("+url+")");
    });
  const attention=failedCount>0&&!recovered;
  const preference = useContext(ProcessDisplay);
  const [open, setOpen] = useState(preference === "展开" || (streaming && preference !== "收起") || attention);
  useEffect(() => {
    if (attention || preference === "展开" || (streaming && preference !== "收起")) setOpen(true);
    else if (recovered || preference === "收起") setOpen(false);
  }, [streaming,attention,recovered,preference]);
  if (!process?.reasoning && !process?.tools.length) return null;
  return <details className="message-process" aria-label="本轮处理过程" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span aria-hidden="true">⌄</span><span>{streaming ? "本轮处理中" : "处理过程"}</span>
      {labels.map(title => <strong key={title}>{title}</strong>)}
      {process.reasoning && !streaming && <span>模型返回的思考</span>}
      {process.tools.length > 0 && <span>{process.tools.length} 次工具调用</span>}
      {rejectedCount>0&&<span>{rejectedCount} 项已拒绝</span>}
      {recovered&&<span>已改用公开资料</span>}
      {attention&&<span className="message-process-failure">{failedCount} 项失败</span>}
    </summary>
    <div className="message-process-content">
      {process.reasoning && <section aria-label="模型实际返回的思考"><h4>模型思考</h4><pre className="message-reasoning">{process.reasoning}</pre></section>}
      {process.tools.map((tool, index) => tool.execution ? <ToolCallCard key={tool.toolCallId} {...tool.execution} compact/> :
        <details key={tool.toolCallId} className="message-protocol-call">
          <summary>{formatToolDisplayName(tool.name)} · {outcomes[index]?.title ?? "调用记录"}</summary>
          {outcomes[index] && <p>{outcomes[index]?.description}</p>}
          <dl><dt>工具调用</dt><dd>{tool.toolCallId}</dd><dt>参数</dt><dd><pre>{tool.arguments || JSON.stringify(tool.args, null, 2)}</pre></dd>{tool.result && <><dt>返回内容</dt><dd><pre>{tool.result}</pre></dd></>}</dl>
        </details>)}
    </div>
  </details>;
}
