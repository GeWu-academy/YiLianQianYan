import { useState } from "react";
import type { ProcessToolCall } from "../../types";
import { ChevronDown, Globe2 } from "lucide-react";
import { OnlinePreviewDialog } from "../../features/resources/InteractivePreview";
import { isExternalHttpUrl } from "./externalLink";

export interface WebSource {
  url: string;
  domain: string;
  title: string;
  excerpt?: string;
}

export function replyWebSources(tools: readonly ProcessToolCall[]): Map<string, WebSource> {
  const sources = new Map<string, WebSource>();
  for (const tool of tools) {
    if (tool.name !== "ai_search" || (tool.execution && tool.execution.status !== "success")) continue;
    for(const raw of [tool.result,tool.execution?.result]){
      if(!raw?.trimStart().startsWith("{"))continue;
      try {
        const data = JSON.parse(raw);
        if (data.kind !== "web_search_sources" || !Array.isArray(data.sources)) continue;
        for (const item of data.sources.slice(0, 10)) {
          if (typeof item?.url !== "string" || typeof item.title !== "string" || !isExternalHttpUrl(item.url)) continue;
          const url = new URL(item.url);
          if (!sources.has(url.href)) sources.set(url.href, { url: url.href, domain: url.host, title: item.title.trim() || url.hostname, excerpt: typeof item.excerpt === "string" ? item.excerpt : undefined });
        }
      } catch { /* A truncated history entry can still have a complete execution result. */ }
    }
  }
  return sources;
}

export function ReplyWebSource({ source }: { source: WebSource }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} className="ml-1 rounded-md border border-[var(--border-soft)] px-1.5 py-0.5 align-baseline text-xs text-[var(--text-muted)]" aria-label={`预览来源 ${source.domain}`}>{source.domain}</button>
    {open && <OnlinePreviewDialog href={source.url} source={source} onClose={()=>setOpen(false)}/>}
  </>;
}

export function ReplySourcesList({sources}:{sources:ReadonlyMap<string,WebSource>}){
  const [selected,select]=useState<WebSource>();
  return <details className="reply-sources-list">
    <summary><Globe2 size={15}/>查看搜索来源 · {sources.size}<ChevronDown size={14}/></summary>
    <div>{Array.from(sources.values()).map((item,index)=>
      <button type="button" key={item.url} onClick={()=>select(item)} title={item.url}>
        <span>{index+1}</span><b>{item.title}</b><small>{item.domain}</small>
      </button>)}</div>
    {selected&&<OnlinePreviewDialog href={selected.url} source={selected} onClose={()=>select(undefined)}/>}
  </details>;
}
