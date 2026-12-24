import {
  createContext, useContext, useEffect, useId, useLayoutEffect,
  useMemo, useRef, useState, type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { BookOpenCheck, ChevronDown, LocateFixed, NotebookPen, Pencil, Trash2 } from "lucide-react";
import { listAnnotations, type Annotation } from "../../api/annotations";
import { showToast } from "../ui/CyreneToast";
import { articleText, highlight, restoreRange } from "./annotationRange";
import AnnotationEditor, {type EditAnnotation} from "./AnnotationEditor";
import "./messageAnnotations.css";

const Notes = createContext<{
  messages: Map<string, Annotation[]>;
  edit: (value: EditAnnotation) => void;
} | null>(null);
export const useAnnotate = () => useContext(Notes)?.edit;

export function AnnotationProvider({conversation, children}: {conversation: string | null; children: ReactNode}) {
  const [notes, setNotes] = useState<Annotation[]>([]);
  const [edit, setEdit] = useState<EditAnnotation | null>(null);
  const [error, setError] = useState(false);
  const [retry, reload] = useState(0);
  const active = useRef(false);
  const loading = useRef(false);
  useEffect(() => {
    if (!conversation) return;
    active.current = true;
    loading.current = true;
    let stale = false;
    setError(false);
    void listAnnotations(conversation).then(result => {
      if (stale) return;
      loading.current = false;
      if (!result.ok || !Array.isArray(result.data)) return setError(true);
      setNotes(result.data);
    });
    return () => {stale = true; active.current = false;};
  }, [conversation, retry]);
  const value = useMemo(() => {
    if (!conversation) return null;
    const messages = new Map<string, Annotation[]>();
    for (const note of notes) {
      if (note.conversation_id !== conversation) continue;
      const group = messages.get(note.message_id) ?? [];
      group.push(note);
      messages.set(note.message_id, group);
    }
    return {messages, edit: setEdit};
  }, [notes, conversation]);

  function changed(id: string, note?: Annotation) {
    if (!active.current) return;
    // A delayed history response must not replace a newer edit or resurrect a deletion.
    if (loading.current) reload(n => n + 1);
    setNotes(existing => {
      const rest = existing.filter(item => item.id !== id);
      return note ? [note, ...rest] : rest;
    });
    setEdit(null);
    const withdrawn = edit?.previous?.sync_memory && !note?.sync_memory;
    const action = note ? "注释已保存" : "注释已删除";
    showToast(action + (note?.sync_memory ? "，已同步到本对话记忆" : withdrawn ? "，关联记忆已撤回" : ""), "success");
  }
  return <Notes.Provider value={value}>
    {error && <p role="status" className="annotation-retry">未能加载已有注释
      <button type="button" onClick={() => reload(n => n + 1)}>重试</button></p>}
    {children}
    {conversation && edit && <AnnotationEditor conversation={conversation} edit={edit}
      changed={changed} close={() => setEdit(null)} reload={() => reload(n => n + 1)} />}
  </Notes.Provider>;
}

export function MessageAnnotations({id}: {id: string}) {
  const context = useContext(Notes);
  const notes = context?.messages.get(id);
  return context && notes ? <AnnotationList notes={notes} edit={context.edit} /> : null;
}

function AnnotationList({notes, edit}: {notes: Annotation[]; edit: (value: EditAnnotation) => void}) {
  const [open, setOpen] = useState(false);
  const heading = useId();
  const root = useRef<HTMLDivElement>(null);
  const clearFocus = useRef<() => void>();
  useLayoutEffect(() => {
    const article = root.current!.closest("article")!;
    let clear: (() => void) | undefined;
    // Lazy KaTeX replaces the fallback nodes and their rendered offsets on reload.
    const decorate = () => {
      clear?.();
      const index = articleText(article);
      const ranges = notes.map(note => restoreRange(index, note)).filter((r): r is Range => !!r);
      clear = highlight("chat-annotation", ranges);
      if (!article.querySelector('.lesson-tex-raw[aria-busy]')) observer.disconnect();
    };
    const observer = new MutationObserver(decorate);
    observer.observe(article, {childList:true, subtree:true});
    decorate();
    return () => { observer.disconnect(); clear?.(); clearFocus.current?.(); };
  }, [notes]);

  function locate(note: Annotation) {
    const article = root.current!.closest("article")!;
    const range = restoreRange(articleText(article), note);
    if (!range) {
      showToast("原文排版已变化，暂时无法定位。选段仍保留在注释中。", "info");
      return;
    }
    const details = range.startContainer.parentElement?.closest("details");
    if (details) details.open = true;
    const list = article.closest(".conversation-message-list")!;
    const bounds = list.getBoundingClientRect(), rect = range.getBoundingClientRect();
    list.scrollBy({top: rect.top - bounds.top - Math.max(0, (bounds.height - rect.height) / 2)});
    clearFocus.current?.();
    const clear = highlight("chat-annotation-active", [range]);
    if (clear) {
      const timer = window.setTimeout(clear, 2200);
      clearFocus.current = () => {window.clearTimeout(timer); clear();};
    } else {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
  return <div className="message-annotations" ref={root}>
    <button type="button" className="annotation-heading" aria-label="查看注释" aria-expanded={open}
      aria-controls={heading} onClick={() => setOpen(!open)}>
      <NotebookPen size={15} aria-hidden />{notes.length} 条注释
      {!open && <span>{notes[0].body}</span>}
      <ChevronDown size={15} aria-hidden />
    </button>
    <div id={heading} hidden={!open}>{open && notes.map(note =>
      <div className="message-annotation" key={note.id}>
        <button type="button" aria-label="定位原文" title="定位原文" onClick={() => locate(note)}>
          <LocateFixed size={15} aria-hidden/>{note.quote}
        </button>
        <p className="annotation-body">{note.body}</p>
        <div className="annotation-controls">
          {note.origin === "ai" && <span>AI 辅助</span>}
          {note.sync_memory && note.memory_id &&
            <Link to={`/memory?record=${encodeURIComponent(note.memory_id)}`}>
              <BookOpenCheck size={14} aria-hidden />已同步到本对话记忆
            </Link>}
          <button type="button" aria-label="编辑注释"
            onClick={e => edit({anchor: note, previous: note, opener: e.currentTarget})}><Pencil size={14} aria-hidden />编辑</button>
          <button type="button" aria-label="删除注释" onClick={() => edit({anchor: note, previous: note, remove: true,
            opener: root.current!.querySelector<HTMLButtonElement>(".annotation-heading")!})}>
            <Trash2 size={14} aria-hidden />删除
          </button>
        </div>
      </div>)}
    </div>
  </div>;
}
