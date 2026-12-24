import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, NotebookPen, Quote, RotateCw, Sparkles } from "lucide-react";
import { placeFloatingPanel } from "../ui/floatingPanelPosition";
import { captureAnchor, passageSelector } from "./annotationRange";
import { useAnnotate } from "./MessageAnnotations";
import "./selectionActions.css";

// Scope actions to a single passage. Never include the message controls, process log or other turns.
export function selectedPassage(root: Element) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const passage = element?.closest(passageSelector);
  const article = passage?.closest<HTMLElement>("article[data-message-id]");
  if (!passage || !article || !root.contains(passage)) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  return { text, range, article, answer: !!passage.closest(".conversation-message-assistant") };
}

type Passage = NonNullable<ReturnType<typeof selectedPassage>>;

interface Props {
  viewport: RefObject<HTMLDivElement>;
  onQuote?: (text: string) => void;
  persistedMessageIds?: ReadonlySet<string>;
}

export default function SelectionActions({ viewport, onQuote, persistedMessageIds }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const annotate = useAnnotate();
  const [passage, setPassage] = useState<Passage | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const canQuote = passage?.answer && onQuote && (!persistedMessageIds || persistedMessageIds.has(passage.article.dataset.messageId!));

  useEffect(() => {
    const list = viewport.current!;
    let dragging = false;
    const refresh = () => {
      if (dragging) return;
      setPassage(selectedPassage(list));
      setCopied("idle");
    };
    const dismiss = () => { dragging = false; setPassage(null); };
    const start = (e: PointerEvent) => {
      if (panel.current?.contains(e.target as Node)) return;
      setPassage(null);
      dragging = e.button === 0 && list.contains(e.target as Node);
    };
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      refresh();
    };
    // One listener for the list, even for histories with thousands of messages.
    document.addEventListener("selectionchange", refresh);
    document.addEventListener("pointerdown", start);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("selectionchange", refresh);
      document.removeEventListener("pointerdown", start);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [viewport]);

  useLayoutEffect(() => {
    const bar = panel.current, list = viewport.current;
    if (!bar || !list || !passage) return;
    const { range, article } = passage;
    const place = () => {
      const bounds = list.getBoundingClientRect();
      const rect = range.getBoundingClientRect();
      if (!list.contains(article) || !rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
        setPassage(null);
        return;
      }
      const local = {
        left: rect.left - bounds.left, right: rect.right - bounds.left,
        top: rect.top - bounds.top, bottom: rect.bottom - bounds.top,
      };
      const position = placeFloatingPanel(local, bar.getBoundingClientRect(), bounds, "selection");
      bar.style.left = Math.round(bounds.left + position.left) + "px";
      bar.style.top = Math.round(bounds.top + position.top) + "px";
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const within = bar.contains(document.activeElement);
      if (event.key === "Escape") {
        event.preventDefault();
        if (within) article.focus({ preventScroll: true });
        setPassage(null);
      } else if (event.key === "Tab" && !within && !event.shiftKey) {
        event.preventDefault();
        bar.querySelector("button")?.focus({ preventScroll: true });
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    observer.observe(bar);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", keydown);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", keydown);
    };
  }, [passage, viewport]);

  if (!passage) return null;
  const canAnnotate = annotate && passage.article.dataset.annotatable === "true" &&
    (!persistedMessageIds || persistedMessageIds.has(passage.article.dataset.messageId!));
  const add = (ai: boolean) => {
    const anchor = captureAnchor(passage.article, passage.range);
    if (anchor) annotate?.({anchor, ai, opener: passage.article});
    window.getSelection()?.removeAllRanges();
    setPassage(null);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(passage.text);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };
  return createPortal(<div className="chat-selection-actions" ref={panel} role="group" aria-label="选中文字操作"
    onMouseDown={event => event.preventDefault()}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPassage(null); }}>
    {canQuote && <button type="button" aria-label="引用选中内容追问" onClick={() => {
      window.getSelection()?.removeAllRanges();
      setPassage(null);
      onQuote(passage.text);
    }}><Quote size={15} aria-hidden="true"/>追问</button>}
    {canAnnotate && <>
      <button type="button" aria-label="写注释" onClick={() => add(false)}>
        <NotebookPen size={15} aria-hidden />写注释
      </button>
      <button type="button" aria-label="AI 注释" title="将选段、所涉公式和同一条消息的附近原文发给本对话模型。仅使用选段请先点「写注释」。" onClick={() => add(true)}>
        <Sparkles size={15} aria-hidden />AI 注释
      </button>
    </>}
    <button type="button" aria-live="polite" data-copy={copied}
      title={copied === "failed" ? "复制失败，点击重试或按 Ctrl+C" : "复制选中内容"}
      onClick={copy}>
      {copied === "copied" ? <><Check size={15} aria-hidden="true"/>已复制</>
        : copied === "failed" ? <><RotateCw size={15} aria-hidden="true"/>重试</>
        : <><Copy size={15} aria-hidden="true"/>复制</>}
    </button>
  </div>, document.body);
}
