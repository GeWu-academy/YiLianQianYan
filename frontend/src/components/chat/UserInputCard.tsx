import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronUp, CornerDownLeft, MessageCircleQuestion, Plus, Square } from "lucide-react";
import type { ConversationInput, UserInputAnswer } from "../../api/chat";
import { ChatVoiceInput, type ChatVoiceControls } from "../../features/voice/ChatVoiceInput";
import { appendFinalTranscriptToComposer } from "../../features/voice/chatVoice";
import "./userInputCard.css";

interface Props {
  question: ConversationInput;
  draft?: UserInputAnswer;
  pending: boolean;
  receiving: boolean;
  error: string | null;
  voice: ChatVoiceControls | null;
  onChange: (answer: UserInputAnswer) => void;
  onAnswer: (answer: UserInputAnswer) => boolean;
  onCancel: () => Promise<void>;
  onParallel: () => void;
}

export default function UserInputCard({ question, draft, pending, receiving, error, voice,
  onChange, onAnswer, onCancel, onParallel }: Props) {
  const [stopping, setStopping] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [notice, setNotice] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const options = useRef<HTMLFieldSetElement>(null);
  const answer = draft ?? {revision:question.revision};
  const text = answer.text ?? "";
  const selected = answer.option_id;
  const choice = question.kind === "single_choice";
  const canType = !choice || question.allow_text;
  const busy = pending || stopping;
  const recording = canType && !!voice && voice.status !== "idle" && voice.status !== "error";
  const tooLong = text.length > 10000 && Array.from(text.trim()).length > 10000;
  const canSubmit = !receiving && !busy && !recording && !tooLong && Boolean(selected || (canType && text.trim()));
  const change = (patch: Partial<UserInputAnswer>) => {
    setNotice("");
    onChange({...answer, ...patch});
  };
  const current = useRef({ answer, onChange });
  current.current = {answer, onChange};

  useEffect(() => {
    if (collapsed || busy || document.querySelector('[aria-modal="true"]') || document.activeElement?.matches("input,textarea,[contenteditable=true]")) return;
    const target = options.current?.querySelector<HTMLInputElement>("input:checked") ??
      options.current?.querySelector<HTMLInputElement>("input") ?? field.current;
    target?.focus({preventScroll:true});
  }, [question.question_id,question.revision,collapsed,busy]);

  useEffect(() => {
    if (!canType || !voice || busy || collapsed) return;
    return voice.subscribeFinal(transcript => {
      const {answer: value, onChange: update} = current.current;
      update({...value,text:appendFinalTranscriptToComposer(value.text ?? "",transcript)});
      field.current?.focus();
    });
  }, [voice, canType, busy, collapsed]);

  const submit = () => {
    if (!canSubmit) return;
    const accepted = onAnswer({revision:question.revision,option_id:selected,text:text.trim() || undefined});
    if (!accepted) setNotice("问题状态已变化，请核对当前问题后再提交。");
  };
  const stop = async () => {
    setStopping(true);
    try { await onCancel(); }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : "停止失败，请重试。"); }
    finally { setStopping(false); }
  };
  const problem = tooLong ? "回答最多 10,000 字，请缩短后再提交。" : notice || (error === "question_already_resolved"
    ? "这个问题已经处理，正在同步对话。" : error === "invalid_answer" ? "请核对选项或填写回答后再提交。" : error);
  if (collapsed) return <div className="reply-return">
    <span title={question.title}>等你回答 · {question.title}</span>
    <button type="button" onClick={()=>setCollapsed(false)}>展开问题 <ChevronUp size={15}/></button>
  </div>;

  return <section className="reply-card" aria-label="需要补充信息" aria-busy={busy}>
    <header>
      <span role="status"><MessageCircleQuestion size={17}/>{pending ? "正在提交回答…" : stopping ? "正在停止…" : receiving ? "正在接收问题…" : "等你回答"}</span>
      <button type="button" onClick={onParallel} disabled={busy || recording}><Plus size={14}/>另开任务</button>
      <button type="button" onClick={()=>setCollapsed(true)} disabled={busy || recording} aria-label="收起问题" title="收起问题，查看对话"><ChevronDown size={17}/></button>
    </header>
    <div className="reply-body">
      <h3 id="reply-question">{question.title}</h3>
      {choice && <fieldset ref={options} disabled={busy} aria-labelledby="reply-question" className="reply-options"
        data-count={question.options.length} onKeyDown={e=>{
          if (e.key==="Enter" && !e.nativeEvent.isComposing && e.keyCode!==229) {e.preventDefault();submit();}
        }}>
        {question.options.map((item,i)=><label key={item.id} className="reply-choice" data-checked={selected===item.id}>
          <input type="radio" name={question.question_id} value={item.id}
            checked={selected===item.id} onChange={()=>change({option_id:item.id})}/>
          <span className="reply-number" aria-hidden="true">{selected===item.id ? <Check size={14}/> : i+1}</span>
          <span><strong>{item.label}</strong>{item.description && <small>{item.description}</small>}</span>
        </label>)}
      </fieldset>}
    </div>
    {canType && <div className="reply-field">
      <textarea ref={field} value={text} rows={1} disabled={busy} aria-describedby="reply-question"
        aria-label={choice ? "补充说明" : "你的回答"}
        placeholder={!choice ? "写下你的回答…" : selected ? "补充说明（可选）" : "也可以直接写下你的答案…"}
        onChange={e=>change({text:e.target.value})}
        onKeyDown={e=>{
          if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
            e.preventDefault();submit();
          }
        }}/>
      {choice && selected && <button type="button" disabled={busy} onClick={()=>{change({option_id:undefined});field.current?.focus();}}>清除选择</button>}
      {!busy && <ChatVoiceInput controls={voice}/>}
    </div>}
    {problem && <p className="reply-issue" role="alert">{problem}</p>}
    <footer>
      <button type="button" className="reply-stop" disabled={stopping} onClick={()=>{if(recording) voice?.cancel();void stop();}}><Square size={13}/>停止本轮</button>
      <span className="reply-key">{choice && !text ? "方向键选择，Enter 提交" : "Shift + Enter 换行"}</span>
      <button type="button" className="reply-submit" aria-label="回答并继续" disabled={!canSubmit} onClick={submit}>
        {pending ? "提交中…" : "回答并继续"}{canType ? <CornerDownLeft size={15}/> : <ArrowRight size={16}/>}
      </button>
    </footer>
  </section>;
}
