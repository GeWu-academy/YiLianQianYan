import {useEffect, useId, useRef, useState} from "react";
import {ChevronDown, ChevronUp, Expand, PanelsTopLeft, Quote, RotateCw} from "lucide-react";
import {getResourceContent} from "../../api/resources";
import type {AttachmentReference} from "../../types";
import {OfflinePage} from "../../features/resources/InteractivePreview";
import ResourcePreviewDialog from "../../features/resources/ResourcePreviewDialog";
import {pageQuote} from "./replyDeliverables";
import {readDemoValues} from "../../features/resources/demoValues";
import "./interactiveAnswer.css";

type Props={file:AttachmentReference;onQuote?:(text:string)=>void;disabled?:boolean};

export default function InteractiveAnswer({file,onQuote,disabled}: Props) {
  const root=useRef<HTMLElement>(null);
  const frameId=useId();
  const lesson=useRef<HTMLIFrameElement>(null);
  const [expanded,setExpanded]=useState(true);
  const [visible,setVisible]=useState(false);
  const [viewer,setViewer]=useState(false);
  const [html,setHtml]=useState<string>();
  const [error,setError]=useState(false);
  const [retry,setRetry]=useState(0);
  const [revision,setRevision]=useState(0);

  // Hydrating a long conversation should not load and execute every historical page.
  useEffect(()=>{
    const el=root.current;
    if (!el || !window.IntersectionObserver) { setVisible(true); return; }
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    },{rootMargin:"120px"});
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);

  useEffect(()=>{
    if(!visible || !expanded || html!==undefined)return;
    const abort=new AbortController();
    setError(false);
    void getResourceContent(file.id,abort.signal).then(content=>content.text()).then(text=>{
      if(!abort.signal.aborted)setHtml(text);
    }).catch(()=>{if(!abort.signal.aborted)setError(true);});
    return ()=>abort.abort();
  },[visible,expanded,html,file.id,retry]);

  const ask=async()=>{
    const frame=lesson.current;
    const values=frame?await readDemoValues(frame):"";
    if(root.current&&lesson.current===frame)onQuote?.(pageQuote(file,values));
  };
  const Toggle=expanded?ChevronUp:ChevronDown;
  return <section className="answer-page" aria-label={"互动网页 "+file.name} ref={root}>
    <header className="answer-page-bar">
      <button type="button" className="answer-page-title" aria-label={"预览附件 "+file.name}
        title={"放大预览、查看源码或下载 "+file.name} onClick={()=>setViewer(true)}>
        <PanelsTopLeft size={17} aria-hidden="true"/>
        <strong>{file.name.replace(/\.html?$/i,"")}</strong>
        <Expand size={15} aria-hidden="true"/>
      </button>
      {onQuote&&<button className="answer-page-quote" type="button" onClick={()=>void ask()}
        disabled={disabled} aria-label="追问此页" title="引用此页和已调整的演示数值，发送前可以查看">
        <Quote size={14} aria-hidden="true"/><span>追问此页</span>
      </button>}
      {expanded&&<button type="button" aria-label="重新运行" title="重新运行" disabled={html===undefined}
        onClick={()=>setRevision(value=>value+1)}><RotateCw size={15} aria-hidden="true"/></button>}
      <button type="button" aria-expanded={expanded} aria-controls={frameId}
        aria-label={expanded?"收起网页":"展开网页"} title={expanded?"收起网页":"展开网页"}
        onClick={()=>setExpanded(value=>!value)}><Toggle size={17} aria-hidden="true"/></button>
    </header>
    <div id={frameId} hidden={!expanded} className="answer-page-stage">
      {html!==undefined?<OfflinePage key={revision} html={html} lessonRef={lesson} title={"互动网页 "+file.name}/>:
        error?<div role="alert"><span>页面暂时无法加载</span><button type="button" onClick={()=>setRetry(value=>value+1)}>重新加载</button></div>:
        <div role="status">正在加载互动网页…</div>}
    </div>
    {viewer&&<ResourcePreviewDialog file={file} source={{kind:"resource",id:file.id}} onClose={()=>setViewer(false)}/>}
  </section>;
}
