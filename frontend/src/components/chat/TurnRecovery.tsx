import {useState, lazy, Suspense} from "react";
import {Link} from "react-router-dom";
import {ArrowUpRight, CircleAlert, FilePenLine, BellPlus} from "lucide-react";
import {presentExecutionError} from "./errorDisplay";
import {recoveryFor} from "./turnGuide";
import type {Message} from "../../types";
import "./turnGuide.css";

const FollowUp = lazy(()=>import("./ChatFollowUp"));

export interface RecoveryActions {
  conversationId:string;
  userMessageId:string;
  prepare:(draft:string)=>void;
}

export default function TurnRecovery({ error, onRetry, onLocateMessage, retryLabel, recovery, messages }: {
  error:string; onRetry?:()=>void; onLocateMessage?:()=>void; retryLabel?:string; recovery?:RecoveryActions; messages:Message[];
}) {
  const [following,follow]=useState(false);
  const presentation=presentExecutionError(error);
  const step=recovery && recoveryFor(messages,recovery.userMessageId);
  return <section className="conversation-error-notice turn-recovery" aria-label="任务执行错误">
    <h3><CircleAlert size={17} aria-hidden="true"/>{step?.failed ? "「"+step.failed+"」未完成" : "任务没有成功完成"}</h3>
    <p>{presentation.message}</p>
    {!!step?.facts.length && <ul>{step.facts.map(fact=><li key={fact}>{fact}</li>)}</ul>}
    {step && <p className="turn-note">续办保留记录，编辑草稿后再发送。回退会移除本轮记录，无法撤销已执行的操作。</p>}
    <div className="turn-actions">
      {step && recovery && <button type="button" className="turn-continue" onClick={()=>recovery.prepare(step.draft)}>
        <FilePenLine size={15}/>生成续办草稿</button>}
      {presentation.action && <Link to={presentation.action.href}>{presentation.action.label}<ArrowUpRight size={14}/></Link>}
      {onLocateMessage && <button type="button" onClick={onLocateMessage}>定位原问题</button>}
      {onRetry && <button type="button" onClick={onRetry}>{retryLabel || "重新尝试"}</button>}
      {step && recovery && step.request.content.trim() && <button type="button" onClick={()=>follow(true)}><BellPlus size={15}/>交给小涟跟进</button>}
    </div>
    <details><summary>查看错误日志</summary>
      {presentation.code && <p>错误代码 {presentation.code}</p>}<pre>{presentation.technical}</pre>
    </details>
    {following && step && recovery && <Suspense fallback={<p role="status">正在载入跟进设置…</p>}>
      <FollowUp conversation={recovery.conversationId} message={step.request} close={()=>follow(false)}/>
    </Suspense>}
  </section>;
}
