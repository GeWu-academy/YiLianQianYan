import { lazy, memo, Suspense, useMemo, useState, type ReactNode } from "react";
import type {ChatContext} from "../../features/today/deadline";
import type { Element, ElementContent, Root } from "hast";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {mathMarkdown} from "./mathMarkdown";
import {structureLesson} from "./lessonStructure";
import "./lessonMarkdown.css";
import { Link } from "react-router-dom";
import { markdownLineTailPlugins } from "../../utils/markdownLineTail";
import { readKnowledgeAnchor } from "../../features/knowledge/knowledgeAnchor";
import { isExternalHttpUrl, openExternalUrl } from "./externalLink";
import { ReplyWebSource, type WebSource } from "./ReplyWebSources";

import { HtmlCodePreview, OfflinePage, OnlinePreview, isHtmlSnippet } from "../../features/resources/InteractivePreview";

const DeadlineTable = lazy(()=>import("../../features/today/DeadlineTable"));
const markdownPlugins:Options["remarkPlugins"] = [remarkGfm,[remarkMath,{singleDollarTextMath:false}]];
const TexFormula=lazy(()=>import("./TexFormula"));
function formula(node:Element, block:boolean, streaming:boolean){
  const source=node.children.map(n=>n.type==="text"?n.value:"").join("").trimEnd();
  return <Suspense fallback={<span className="lesson-tex-raw" aria-busy="true">{source}</span>}>
    <TexFormula source={source} block={block} streaming={streaming}/>
  </Suspense>;
}
export function ReplyCode({ language, source, children, streaming }: { language: string; source: string; children:ReactNode; streaming?:boolean }) {
  const [inline, showInline] = useState(false);
  const runnable=!streaming&&isHtmlSnippet(language,source);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const copyCode = async () => {
    try { await navigator.clipboard.writeText(source); setCopied("copied"); }
    catch { setCopied("failed"); }
  };
  return <>
    <div className="reply-code-heading"><span>{language || "代码"}</span>
      {!streaming&&<div>
        {runnable&&<button type="button" className="reply-preview-action" aria-pressed={inline}
          onClick={()=>showInline(value=>!value)}>{inline?"停止并查看源码":"就地运行"}</button>}
        {runnable&&!inline&&<HtmlCodePreview html={source}/>}
        <button type="button" className="reply-preview-action" onClick={() => void copyCode()}>{copied === "copied" ? "已复制" : copied === "failed" ? "复制失败，重试" : "复制代码"}</button>
      </div>}
    </div>
    {runnable&&inline?<OfflinePage html={source} title="回答内交互网页"/>:children}
  </>;
}

function renderComponents(sources: ReadonlyMap<string, WebSource> | undefined, streaming: boolean, origin?:ChatContext, directLinks?:ReadonlySet<string>): Components {
  return {
  span: ({ node, ...props }) => <span key={node?.properties.dataStreamOffset?.toString()} {...props} />,
  a: ({ node: _node, href, children, ...props }) => {
    if (href && /^\/chat\/[a-zA-Z0-9_-]+\?message=[a-zA-Z0-9_-]+$/.test(href)) {
      return <Link to={href}>{children}</Link>;
    }
    if (href?.startsWith("/knowledge?") && readKnowledgeAnchor(new URLSearchParams(href.slice(11)))) {
      return <Link to={href}>{children}</Link>;
    }
    const external = Boolean(href && isExternalHttpUrl(href));
    const source = external && sources ? sources.get(new URL(href!).href) : undefined;
    return (
      <>
        {external && !streaming && !directLinks?.has(new URL(href!).href) ? <OnlinePreview href={href!} title={props.title}>{children}</OnlinePreview> : <a
          {...props}
          href={href}
          target={external ? "_blank" : undefined}
          rel={external ? "noreferrer" : undefined}
          onClick={external ? (event) => {
            event.preventDefault();
            void openExternalUrl(href!);
          } : undefined}
        >
          {children}
        </a>}
        {source && <ReplyWebSource source={source} />}
      </>
    );
  },
  img: ({ node: _node, src, alt, ...props }) => {
    const target = src?.startsWith("//") ? `https:${src}` : src;
    if (!target || !isExternalHttpUrl(target)) return <img {...props} src={src} alt={alt || ""} />;
    return <button type="button" className="underline text-[var(--accent-soft-fg)]" onClick={() => void openExternalUrl(target)}>
      {alt ? `打开图片 · ${alt}` : "打开外部图片"}
    </button>;
  },
  table: ({ node, children, ...props }) => {
    const original=<div className="table-scroll-container my-3 max-w-full overflow-x-auto">
      <table className="min-w-full divide-y border border-[var(--border-soft)]" {...props}>{children}</table>
    </div>;
    if(!origin || !node || streaming)return original;
    return <Suspense fallback={original}>
      <DeadlineTable table={node} origin={origin}>{original}</DeadlineTable>
    </Suspense>;
  },
  code: ({ node, children, ...props }) => {
    if(node&&props.className?.split(" ").includes("math-inline"))return formula(node,false,streaming);
    return <code {...props}>{children}</code>;
  },
  pre: ({ node, children, ...props }) => {
    const code = node?.children[0];
    if(code?.type==="element"&&Array.isArray(code.properties.className)&&code.properties.className.includes("math-display"))return formula(code,true,streaming);
    const language = code?.type === "element" && Array.isArray(code.properties.className)
      ? code.properties.className.find(name => typeof name === "string" && name.startsWith("language-"))?.toString().slice(9) : undefined;
    const source = code?.type === "element" ? code.children.map(child => child.type === "text" ? child.value : "").join("") : "";
    return <div className="my-3 min-w-0">
      <ReplyCode language={language??""} source={source} streaming={streaming}>
        <pre {...props} className="code-scroll-container max-w-full overflow-x-auto rounded-lg border border-[var(--border-soft)] bg-[var(--surface-muted)] p-3 text-xs">{children}</pre>
      </ReplyCode>
    </div>;
  },
  };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const staticMarkdown = new Set(["pre", "code", "table"]);

function revealStreamingTail(source: string, revealFrom: number) {
  return () => (root: Root) => {
    const letters: Element[] = [];
    const walk = (parent: Root | Element) => {
      for (let i = parent.children.length - 1; i >= 0 && letters.length < 4; i--) {
        const node = parent.children[i];
        if (node.type === "element" && !staticMarkdown.has(node.tagName)) walk(node);
        if (node.type !== "text" || !node.value.trim()) continue;

        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined || end <= revealFrom) continue;
        const appended = source.slice(revealFrom, end);
        if (start < revealFrom && !node.value.endsWith(appended)) continue;
        const boundary = start < revealFrom ? node.value.length - appended.length : 0;

        const segments = graphemes.segment(node.value);
        const tail: ElementContent[] = [];
        let cursor = node.value.length;
        while (cursor > boundary && letters.length < 4) {
          const part = segments.containing(cursor - 1);
          if (!part || part.index < boundary) break;
          cursor = part.index;
          const glyph = { type: "text" as const, value: part.segment };
          if (!part.segment.trim()) {
            tail.push(glyph);
            continue;
          }
          const letter: Element = {
            type: "element",
            tagName: "span",
            properties: { className: ["stream-letter"], dataStreamOffset: end - node.value.length + part.index },
            children: [glyph],
          };
          tail.push(letter);
          letters.push(letter);
        }
        if (tail.length) {
          if (cursor) tail.push({ type: "text", value: node.value.slice(0, cursor) });
          parent.children.splice(i, 1, ...tail.reverse());
        }
      }
    };
    walk(root);
    letters.reverse().forEach((letter, index) => { letter.properties.style = `animation-delay: ${index * 20}ms`; });
  };
}

export default memo(function ConversationMarkdown({ text, revealFrom, sources, streaming = false, origin, directLinks }: { directLinks?:ReadonlySet<string>; origin?:ChatContext; text: string; revealFrom?: number; streaming?: boolean; sources?: ReadonlyMap<string, WebSource> }) {
  const components = useMemo(() => renderComponents(sources, streaming, origin, directLinks), [sources, streaming, origin, directLinks]);
  const rendered=useMemo(()=>mathMarkdown(structureLesson(text,streaming)),[text,streaming]);
  const showLesson=rendered!==text||/(?:^|\n)#{1,3}\s|\$\$/.test(rendered);
  const cursor=revealFrom===undefined?undefined:Math.max(0,rendered.length-(text.length-revealFrom));
  return (
    <div className={"conversation-markdown prose prose-sm min-w-0 max-w-none"+(showLesson?" lesson-prose":"")}>
      <ReactMarkdown
        remarkPlugins={markdownPlugins}
        rehypePlugins={cursor === undefined ? markdownLineTailPlugins : [revealStreamingTail(rendered, cursor), ...markdownLineTailPlugins]}
        components={components}
      >{rendered}</ReactMarkdown>
    </div>
  );
});
