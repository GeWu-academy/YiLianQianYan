import { useEffect, useState, type Ref, type ReactNode } from "react";
import { Code2, Play, RotateCw, ArrowUpRight } from "lucide-react";
import { Button, Modal } from "../../components/ui";
import { openExternalUrl } from "../../components/chat/externalLink";
import { demoValueScript } from "./demoValues";
import "./interactivePreview.css";

const offlinePolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";

export function isHtmlSnippet(language:string,source:string) {
  return /^(?:html?|html5)$/i.test(language) || (!language && /^\s*(?:<!doctype\s+html\b|<html[\s>])/i.test(source));
}
export function OfflinePage({ html, title, lessonRef }: { html: string; title: string; lessonRef?: Ref<HTMLIFrameElement> }) {
  return <iframe ref={lessonRef} title={title} className="interactive-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer"
    srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${offlinePolicy}"><style>html{color-scheme:light}body{overflow-wrap:anywhere}img,video,canvas{max-width:100%}</style>${lessonRef ? demoValueScript : ""}${html}`}/>;
}

export function HtmlCodePreview({ html }: { html: string }) {
  const [open, setOpen] = useState(false);
  const [revision,restart]=useState(0);
  return <>
    <button type="button" className="reply-preview-action" onClick={() => setOpen(true)}><Play size={14}/>运行网页</button>
    {open && <Modal open layout="viewer" size="xl" title="离线网页" onClose={() => setOpen(false)}
      footer={<Button type="button" size="sm" variant="secondary" onClick={()=>restart(n=>n+1)}><RotateCw size={14}/>重新运行</Button>}>
      <p className="interactive-preview-note">离线运行，仅加载页面内嵌的素材和脚本。</p>
      <OfflinePage key={revision} html={html} title="交互式离线网页"/>
    </Modal>}
  </>;
}

export function onlineKind(href:string){
  const path=new URL(href).pathname;
  if(/\.(mp4|webm|ogv|m4v|mov)$/i.test(path))return "预览视频";
  if(/\.(mp3|ogg|wav|flac|m4a)$/i.test(path))return "预览音频";
  if(/\.pdf$/i.test(path))return "预览 PDF";
  return "预览网页";
}

export function OnlinePreviewDialog({ href, onClose, source }: {
  href:string; onClose:()=>void;source?:{title:string;excerpt?:string}
}){
  const [revision,reload]=useState(0);
  const [status,show]=useState<"loading"|"idle"|"slow"|"error">("loading");
  const label=onlineKind(href);
  useEffect(()=>{
    if(status!=="loading")return;
    const timer=setTimeout(()=>show("slow"),10000);
    return ()=>clearTimeout(timer);
  },[status,revision]);
  const media={src:href,controls:true,preload:"metadata",onLoadedMetadata:()=>show("idle"),onError:()=>show("error")};
  const host=new URL(href).host;
  return <Modal open layout="viewer" size="xl" title={label+" · "+host} onClose={onClose}
    footer={<>
      <Button type="button" size="sm" variant="secondary" onClick={()=>{show("loading");reload(n=>n+1);}}><RotateCw size={14}/>重新加载</Button>
      <Button type="button" size="sm" onClick={()=>{onClose();void openExternalUrl(href);}}>在内置浏览器打开<ArrowUpRight size={14}/></Button>
    </>}>
    {source&&<div className="online-preview-source"><strong>{source.title}</strong>
      {source.excerpt&&<details open><summary>检索摘要</summary><p>{source.excerpt}</p></details>}
    </div>}
    <div className="interactive-preview-note" role={status==="error"?"alert":"status"}>
      {status==="loading"?"正在载入…":status==="slow"?"载入时间较长，可以重新加载或在内置浏览器继续。":
        status==="error"?"当前内容无法嵌入或播放，请用内置浏览器查看原页。":
        label==="预览网页"||label==="预览 PDF"?"若页面空白、需要登录或限制嵌入，可在内置浏览器继续。":null}
    </div>
    {label==="预览视频"?<video key={revision} {...media} className="interactive-preview-video" playsInline/>:
      label==="预览音频"?<audio key={revision} {...media} className="interactive-preview-audio"/>:
      <iframe key={revision} className="interactive-preview-frame" title={label} src={href}
        onLoad={()=>show("idle")} onError={()=>show("error")} allowFullScreen
        sandbox="allow-scripts allow-forms allow-presentation" referrerPolicy="no-referrer"/>}
  </Modal>;
}

export function OnlinePreview({ href, children, title }: { href: string; children: ReactNode; title?: string }) {
  const [open, setOpen] = useState(false);
  const label=onlineKind(href);
  return <>
    <a href={href} target="_blank" rel="noreferrer" title={title || label} onClick={event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setOpen(true);
    }}>{children}</a>
    {open && <OnlinePreviewDialog href={href} onClose={()=>setOpen(false)}/>}
  </>;
}

export function HtmlSourceToggle({ showSource, onChange }: {showSource: boolean; onChange: () => void}) {
  return <button type="button" className="reply-preview-action" onClick={onChange} aria-pressed={showSource}><Code2 size={14}/>{showSource ? "返回网页" : "查看源码"}</button>;
}
