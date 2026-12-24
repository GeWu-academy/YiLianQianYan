import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  deleteAnnotation, draftAnnotation, saveAnnotation,
  type Annotation, type AnnotationAnchor, type AnnotationContent,
} from "../../api/annotations";
import Button from "../ui/Button";
import Modal from "../ui/Modal";
import { articleText, nearbyContext } from "./annotationRange";

export interface EditAnnotation {
  anchor: AnnotationAnchor;
  previous?: Annotation;
  remove?: boolean;
  ai?: boolean;
  opener: HTMLElement;
}

export function annotationError(quote: string, body: string, sync: boolean) {
  const quoteLength = Array.from(quote.trim()).length, length = Array.from(body.trim()).length;
  if (quoteLength > 1500) return "选中文字超过 1500 字，请重新选择较短的段落。";
  if (length > 1500) return "注释最多 1500 字，请精简后再保存。";
  if (sync && length + quoteLength > 1950) return "同步时原文和注释合计最多 1950 字，请精简或取消同步。";
  return "";
}

export default function AnnotationEditor({conversation, edit, close, changed, reload}: {
  conversation: string;
  edit: EditAnnotation;
  close: () => void;
  changed: (id: string, note?: Annotation) => void;
  reload: () => void;
}) {
  const {anchor, previous, remove, ai, opener} = edit;
  const [context] = useState(() => {
    const article = opener.closest<HTMLElement>("article[data-message-id]");
    if (!remove && article?.dataset.messageId === anchor.message_id)
      return nearbyContext(articleText(article), anchor);
  });
  const [includeContext, setIncludeContext] = useState(!!context);
  const [body, setBody] = useState(previous?.body ?? "");
  const [origin, setOrigin] = useState<AnnotationContent["origin"]>(previous?.origin ?? "user");
  const [sync, setSync] = useState(previous?.sync_memory ?? false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState(false);
  const [candidate, setCandidate] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [discard, setDiscard] = useState(false);
  const started = useRef(false);
  const issue = annotationError(anchor.quote, body, sync);
  const tooLong = Boolean(annotationError(anchor.quote, "", false));
  const longInstruction = Array.from(instruction.trim()).length > 500;
  const dirty = body !== (previous?.body ?? "") || sync !== (previous?.sync_memory ?? false);

  function useCandidate(text: string) {
    setBody(text);
    setOrigin("ai");
    setCandidate("");
    if (!previous?.sync_memory) setSync(false);
  }

  async function generate() {
    if (pending || tooLong || longInstruction) return;
    setPending(true);
    setAttempted(true);
    setError("");
    const result = await draftAnnotation(conversation, anchor, instruction, includeContext ? context : undefined);
    setPending(false);
    if (!result.ok || !result.data.note?.trim()) {
      setError(result.ok ? "没有生成注释，请重试或手写。" : "生成失败，可重试或手写。" + result.error);
      return;
    }
    if (!body.trim()) useCandidate(result.data.note.trim());
    else setCandidate(result.data.note.trim());
  }
  useEffect(() => {
    // StrictMode can replay mount effects. One explicit click issues one draft request.
    if (ai && !started.current) {
      started.current = true;
      void generate();
    }
  }, []);

  async function submit() {
    if (saving || pending) return;
    setSaving(true);
    setError("");
    if (remove && previous) {
      const result = await deleteAnnotation(previous);
      if (result.ok && result.data.deleted) return changed(previous.id);
      if (!result.ok && result.status === 409) reload();
      setError(result.ok ? "未能确认删除，请重新检查。" : result.error);
    } else {
      const result = await saveAnnotation(conversation, anchor, {body: body.trim(), origin, sync_memory: sync}, previous);
      if (result.ok) return changed(result.data.id, result.data);
      if (result.status === 409) reload();
      setError(result.error);
    }
    setSaving(false);
  }
  const title = remove ? "删除注释" : previous ? "编辑注释" : "添加注释";
  const requestClose = () => {
    if (discard) setDiscard(false);
    else if (dirty) setDiscard(true);
    else close();
  };
  return <Modal open title={title} size={remove ? "sm" : "md"} closeDisabled={saving} variant={remove ? "danger" : "default"}
    returnFocusRef={{current: opener}} onClose={requestClose}
    footer={discard ? <>
      <Button variant="secondary" onClick={() => setDiscard(false)}>继续编辑</Button>
      <Button variant="danger" onClick={close}>放弃修改</Button>
    </> : <>
      <Button variant="ghost" disabled={saving} onClick={close}>取消</Button>
      <Button variant={remove ? "danger" : "primary"} loading={saving}
        disabled={pending || (!remove && (!body.trim() || !!issue))} onClick={() => void submit()}>
        {remove ? "确认删除" : "保存注释"}
      </Button>
    </>}>
    <div className="annotation-editor">
      <blockquote>{anchor.quote}</blockquote>
      {discard ? <p role="alert">有未保存的修改，确定放弃吗？</p>
        : remove ? <><p className="annotation-body">{previous?.body}</p>
          <p>删除后无法恢复这条注释。{previous?.sync_memory && "关联的本对话记忆也将撤回。"}</p></>
        : <>
          <label>注释内容
            <textarea autoFocus aria-label="注释内容" rows={5} value={body} readOnly={pending || saving}
              placeholder={pending ? "正在生成草稿…" : "写下你的理解、疑问或补充…"}
              onChange={e => {setBody(e.target.value); if (!e.target.value.trim()) setOrigin("user");}} />
          </label>
          {candidate && <div className="annotation-candidate">
            <strong>AI 草稿</strong><p className="annotation-body">{candidate}</p>
            <Button size="sm" variant="secondary" onClick={() => useCandidate(candidate)}>替换正文</Button>
            <Button size="sm" variant="ghost" onClick={() => useCandidate(body.trimEnd() + "\n" + candidate)}>追加到末尾</Button>
            <Button size="sm" variant="ghost" onClick={() => setCandidate("")}>忽略</Button>
          </div>}
          <div className="annotation-ai">
            <input aria-label="注释要求" aria-invalid={longInstruction} value={instruction} placeholder="可选要求，如举例解释" disabled={pending || saving}
              onChange={e => setInstruction(e.target.value)} />
            <Button size="sm" variant="secondary" loading={pending} loadingLabel="生成中" disabled={saving || tooLong || longInstruction}
              onClick={() => void generate()}><Sparkles size={15} aria-hidden />{attempted ? "重新生成" : "生成 AI 注释"}</Button>
          </div>
          {longInstruction && <p role="alert">注释要求最多 500 字，请精简后再生成。</p>}
          {context && <div className="annotation-scope">
            <label className="annotation-sync">
              <input type="checkbox" checked={includeContext} disabled={saving || pending}
                onChange={e => setIncludeContext(e.target.checked)} />结合附近原文
            </label>
            <details>
              <summary>查看范围</summary>
              <div>{context.before && <p>{context.before}</p>}
                <strong>{context.formula || anchor.quote}</strong>
                {context.after && <p>{context.after}</p>}
              </div>
            </details>
          </div>}
          <p className="annotation-hint" role="status">{pending ? "正在生成草稿，关闭后不会保存，模型请求可能继续。" :
            includeContext ? "生成时将选段、要求和同一条消息的附近原文发给模型，涉及公式时附上公式源码。"
              : "生成时仅将选段和要求发给本对话模型。"}</p>
          <label className="annotation-sync">
            <input type="checkbox" aria-label="同步到本对话记忆" checked={sync} disabled={saving || pending}
              onChange={e => setSync(e.target.checked)} />同步到本对话记忆
          </label>
          {(sync || previous?.sync_memory) && <p className="annotation-hint">{sync
            ? "保存后，原文和注释可用于本对话后续回答。" : "保存后将撤回关联记忆，保留注释。"}</p>}
        </>}
      {!discard && (error || issue) && <p role="alert">{issue || error}</p>}
    </div>
  </Modal>;
}
