import { useState, type ReactNode } from "react";
import { Code2, Play } from "lucide-react";
import { Button, Modal } from "../../components/ui";
import { openExternalUrl } from "../../components/chat/externalLink";
import "./interactivePreview.css";

const offlinePolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";

export function OfflinePage({ html, title }: { html: string; title: string }) {
  return <iframe title={title} className="interactive-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer"
    srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${offlinePolicy}">${html}`}/>;
}

export function HtmlCodePreview({ html }: { html: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="reply-preview-action" onClick={() => setOpen(true)}><Play size={14}/>运行网页</button>
    {open && <Modal open layout="viewer" size="xl" title="离线网页" onClose={() => setOpen(false)}>
      <OfflinePage html={html} title="交互式离线网页"/>
    </Modal>}
  </>;
}

export function OnlinePreview({ href, children, title }: { href: string; children: ReactNode; title?: string }) {
  const [open, setOpen] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const url = new URL(href);
  const video = /\.(mp4|webm|ogv)$/i.test(url.pathname);
  const pdf = /\.pdf$/i.test(url.pathname);
  const label = video ? "预览视频" : pdf ? "预览 PDF" : "预览网页";
  return <>
    <a href={href} target="_blank" rel="noreferrer" title={title || label} onClick={event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setMediaError(false);
      setOpen(true);
    }}>{children}</a>
    {open && <Modal open layout="viewer" size="xl" title={`${label} · ${url.host}`} onClose={() => setOpen(false)}
      footer={<Button size="sm" variant="secondary" onClick={() => {setOpen(false); void openExternalUrl(href);}}>在内置浏览器打开</Button>}>
      {video ? <><video className="interactive-preview-video" controls playsInline preload="metadata" src={href} onError={() => setMediaError(true)}/>
        {mediaError && <p role="alert">无法播放此地址，可在内置浏览器查看原页。</p>}</>
        : <><p className="interactive-preview-note">部分网站限制嵌入或需要登录，可在内置浏览器继续。</p>
          <iframe className="interactive-preview-frame" title={label} src={href} sandbox="allow-scripts allow-forms allow-presentation" referrerPolicy="no-referrer"/></>}
    </Modal>}
  </>;
}

export function HtmlSourceToggle({ showSource, onChange }: {showSource: boolean; onChange: () => void}) {
  return <button type="button" className="reply-preview-action" onClick={onChange} aria-pressed={showSource}><Code2 size={14}/>{showSource ? "返回网页" : "查看源码"}</button>;
}
