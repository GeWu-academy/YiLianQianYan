import {lazy,Suspense} from "react";
import {ArrowUpRight, Globe2, ImageOff} from "lucide-react";
import type {ProcessToolCall} from "../../types";
import {openExternalUrl} from "./externalLink";
import {useReplyImage, type ReplyImage} from "./ReplyImagePreviews";
import "./webpagePreviews.css";

const InlineWebPage=lazy(()=>import("./InlineWebPage"));

function originalArgs(call:ProcessToolCall):Record<string,unknown>|undefined {
  if(!call.arguments)return;
  try{return JSON.parse(call.arguments);}catch{return;}
}

// Use the exact user-approved target, never a link inferred from page content.
export function previewTarget(call:ProcessToolCall){
  if(call.name!=="open_url")return;
  const original=originalArgs(call);
  const args=call.execution?.args??call.args;
  if(["external","pause","resume"].includes(String(original?.mode??args?.mode)))return;
  const address=original?.url??args?.url;
  if(typeof address!=="string")return;
  try{
    const url=new URL(address);
    if(!["https:","http:"].includes(url.protocol)||url.username||url.password)return;
    return url;
  }catch{return;}
}

export function previewLinks(calls?:readonly ProcessToolCall[],images?:readonly ReplyImage[]){
  const links=new Map<string,{call:ProcessToolCall;target:URL;image?:ReplyImage}>();
  for(const call of calls??[]){
    const target=previewTarget(call);
    if(!target)continue;
    const image=images?.find(entry=>entry.webCallId===call.toolCallId);
    const result=call.execution?.result??call.result??"";
    if(!image&&!result.includes("网页预览暂不可用")&&!result.includes("已生成可点击的网页预览")&&!result.includes("视频播放卡已准备好"))continue;
    if(image||!links.has(target.href))links.set(target.href,{call,target,image});
  }
  return links;
}

function Snapshot({image}:{image:ReplyImage}){
  const {preview,failed,setFailed}=useReplyImage(image.resourceId);
  if(failed)return <span className="wp-unavailable"><ImageOff size={16}/>缩略图已不可用，点击查看原网页</span>;
  return <span className="wp-frame">
    {preview?<img alt="" loading="lazy" decoding="async" src={preview.url} onError={()=>setFailed(true)}/>:
      <span className="wp-loading" role="status">正在读取预览…</span>}
  </span>;
}

export default function WebpagePreviews({calls,images,conversation}:{conversation?:string|null;calls?:readonly ProcessToolCall[];images?:readonly ReplyImage[]}){
  const cards=Array.from(previewLinks(calls,images).values(),({call,target,image})=>{
    const label=image?.title&&image.title!=="网页预览"?image.title:target.host;
    const fallback=<button key={call.toolCallId} type="button" className="wp-link"
      aria-label={"进入网页 "+target.host} title={"在内置浏览器打开 "+target.host}
      onClick={()=>void openExternalUrl(target.href)}>
      {image&&<Snapshot key={image.resourceId} image={image}/>}
      <span className="wp-caption">
        <Globe2 size={18} aria-hidden="true"/>
        <span className="wp-text"><b>{label}</b>{label!==target.host&&<small>{target.host}</small>}</span>
        <span className="wp-action">进入网页<ArrowUpRight size={15}/></span>
      </span>
    </button>;
    const play=(originalArgs(call)?.mode??call.execution?.args?.mode??call.args?.mode)==="play";
    if(!conversation||!image)return fallback;
    return <Suspense key={call.toolCallId} fallback={fallback}>
      <InlineWebPage conversation={conversation} call={call.toolCallId} label={label} target={target} play={play} fallback={fallback}/>
    </Suspense>;
  });
  return cards.length?<div className="wp-list" role="group" aria-label="网页预览">{cards}</div>:null;
}
