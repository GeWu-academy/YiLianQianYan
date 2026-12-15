import {Globe2, ChevronLeft, ChevronRight, LoaderCircle} from "lucide-react";
import {useState} from "react";
import type {ProcessToolCall} from "../../types";
import {formatToolDisplayName} from "./toolDisplay";
import {ReplyImagePreview,type ReplyImage,type OpenReplyImage} from "./ReplyImagePreviews";
import "./browserActivity.css";

type Props={calls?:readonly ProcessToolCall[]; images?:readonly ReplyImage[]; onOpen?:OpenReplyImage};
const short=(value:unknown,max=120)=>typeof value==="string"?value.trim().slice(0,max):"";

export function browserStep(call:ProcessToolCall){
  const raw=call.execution?.result??call.result??"";
  let label="",body="",host="";
  const args=call.execution?.args??call.args;
  try{
    const json=raw.slice(raw.indexOf("{"));
    const data=JSON.parse(json);
    label=short(data?.tab?.title);
    body=short(data?.observation?.text,480);
    host=short(data?.tab?.url,2048);
  }catch{/* A running or rejected operation may have no page observation. */}
  try{
    const url=new URL(host||short(args?.url,2048));
    host=["https:","http:"].includes(url.protocol)?url.host:"";
  }catch{host="";}
  const execution=call.execution;
  const state=execution?.approvalStatus==="pending"?"等待确认"
    :execution?.status==="blocked" || execution?.approvalStatus==="rejected"?"已阻止"
    :execution?.status==="error" || execution?.verificationStatus==="failed"?"未完成"
    :execution?.status==="running"?"进行中":execution?.status==="success"?"已完成":raw.includes("UNTRUSTED_BROWSER_DATA:")?"已读取":"操作记录";
  return {label,body,host,state,action:formatToolDisplayName(call.name),id:call.toolCallId};
}

export default function BrowserActivity({calls,images,onOpen}:Props){
  const [pinned,setPinned]=useState<string>();
  const browser=calls?.filter(c=>c.name.startsWith("visible_browser_") && c.name!=="visible_browser_fill_credential")??[];
  if(!browser.length)return null;
  const index=browser.findIndex(c=>c.toolCallId===pinned);
  const position=index<0?browser.length-1:index;
  const step=browserStep(browser[position]);
  const image=images?.filter(i=>i.browser).slice(-1)[0] ?? undefined;
  const latest=position===browser.length-1;
  return <section className="chat-web-activity" aria-label="浏览器实时进度">
    <header>
      <span className="chat-web-mark">{step.state==="进行中"?<LoaderCircle className="web-running" size={20}/>:<Globe2 size={21}/>}</span>
      <div><strong>浏览器</strong><span aria-live="polite">{step.state} · {step.action}</span></div>
      {browser.length>1 && <nav aria-label="浏览步骤">
        <button aria-label="上一步" disabled={!position} onClick={()=>setPinned(browser[position-1].toolCallId)}><ChevronLeft size={15}/></button>
        {position+1}/{browser.length}
        <button aria-label="下一步" disabled={latest} onClick={()=>setPinned(position===browser.length-2?undefined:browser[position+1].toolCallId)}><ChevronRight size={15}/></button>
      </nav>}
    </header>
    {(step.label || step.host || step.body) && <div className="chat-web-document">
      {step.host && <small>{step.host}</small>}
      {step.label && <b>{step.label}</b>}
      {step.body && <p>{step.body}</p>}
    </div>}
    {latest && image && onOpen && <figure><figcaption>最近一次网页截图</figcaption>
      <ReplyImagePreview key={image.id} image={image} onOpen={onOpen}/></figure>}
    {!latest && <button className="web-follow" onClick={()=>setPinned(undefined)}>跟随最新进度</button>}
  </section>;
}
