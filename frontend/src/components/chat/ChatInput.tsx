import ComposerExtras from "./ComposerExtras";
import "./turnGuide.css";
import { useComposerSkills } from "./ComposerSkills";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { ArrowUp, Square } from "lucide-react";
import { composeWithQuotes, insertSuggestion, type ComposerSuggestion } from "./composerSuggestion";
import ComposerQuotes from "./ComposerQuotes";
import { addQuote } from "./replyDeliverables";
import { getResourcePreview, uploadResource } from "../../api/resources";
import { AttachmentQueue, MAX_ATTACHMENTS, type Attachment } from "../../features/resources/attachmentQueue";
import ResourceAttachments from "../../features/resources/ResourceAttachments";
import { ChatVoiceInput, type ChatVoiceControls } from "../../features/voice/ChatVoiceInput";
import { appendFinalTranscriptToComposer } from "../../features/voice/chatVoice";
import { Button } from "../ui";
import { ApprovalModeControl } from "../../features/security/ApprovalModeControl";
import { ComposerModelControls } from "./ComposerModelControls";
import { adaptiveDepth, modeHint, buildChatRequestOptions, type ChatRequestOptions, type ThinkingMode, type WorkspaceMode } from "./chatRequestOptions";
import { WorkspaceModeControl } from "./WorkspaceModeControl";
import ScreenCaptureDialog, { screenCaptureAvailable } from "../../surfaces/desktop/ScreenCaptureDialog";
import "./compactComposer.css";

export interface RestoredComposerDraft {
  id: string;
  text: string;
  resources: Array<{ id: string; name: string }>;
}

interface ConversationDraft { text: string; resources: RestoredComposerDraft["resources"]; quotes: string[] }
// Drafts follow their conversation while this workspace is open, including the unsent first turn.
const composerDrafts = new Map<string | null, ConversationDraft>();

interface ChatInputProps {
  onSend: (text: string, resourceIds?: string[], options?: ChatRequestOptions) => void | boolean | Promise<void | boolean>;
  conversationId?: string | null;
  isLoading: boolean;
  allowSendWhileRunning?: boolean;
  parallelDraft?: boolean;
  acceptsSteering?: boolean;
  disabled?: boolean;
  onStop?: () => void;
  initialAgentId?: string;
  suggestedText?: ComposerSuggestion;
  onTextUsed?: () => void;
  restoredDraft?: RestoredComposerDraft | null;
  /** Injected by GlobalVoiceHost so chat capture cannot create a second runtime. */
  chatVoiceControls?: ChatVoiceControls | null;
  onRequestGlobalVoiceSession?: () => void;
  workspaceMode?: WorkspaceMode;
  onWorkspaceModeChange?: (mode: WorkspaceMode) => Promise<void>;
  modeChanging?: boolean;
  modeError?: string | null;
}

export default function ChatInput({
  onSend,
  conversationId,
  isLoading,
  allowSendWhileRunning = false,
  parallelDraft = false,
  acceptsSteering = false,
  disabled = false,
  onStop,
  initialAgentId,
  suggestedText,
  onTextUsed,
  restoredDraft,
  chatVoiceControls = null,
  onRequestGlobalVoiceSession,
  workspaceMode = "auto",
  onWorkspaceModeChange,
  modeChanging = false,
  modeError,
}: ChatInputProps) {
  const draftKey = conversationId ?? null;
  const [input, setInput] = useState(() => composerDrafts.get(draftKey)?.text ?? "");
  const [quotes, setQuotes] = useState(() => composerDrafts.get(draftKey)?.quotes ?? []);
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const inputRef = useRef(input);
  inputRef.current = input;
  const [modelId, setModelId] = useState("");
  const [agentId, setAgentId] = useState(initialAgentId ?? "");
  useEffect(() => setAgentId(initialAgentId ?? ""), [initialAgentId, conversationId]);
  const [thinking, setThinking] = useState<ThinkingMode>("standard");
  const [smartDepth,setSmartDepth]=useState(true);
  const [supportedDepth,setSupportedDepth]=useState<ThinkingMode[]>(["standard"]);
  const [resourceNotice, setResourceNotice] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const sendInFlight = useRef(false);
  const [queueOwner,setQueueOwner]=useState<{conversationId:typeof conversationId;queue:AttachmentQueue}|null>(null);
  const queue=queueOwner&&queueOwner.conversationId===conversationId?queueOwner.queue:null;
  useEffect(()=>{
    const saved = composerDrafts.get(conversationId ?? null);
    const next=new AttachmentQueue({
      upload: uploadResource,
      preview:getResourcePreview,
      changed:()=>setAttachments(next.snapshot()),
    });
    next.restore(saved?.resources ?? []);
    setInput(saved?.text ?? "");
    setQuotes(saved?.quotes ?? []);
    setResourceNotice("");setQueueOwner({conversationId,queue:next});
    return () => {
      const key = conversationId ?? null;
      const resources = next.snapshot().flatMap(item => item.state === "ready" && item.resourceId ? [{id:item.resourceId,name:item.name}] : []);
      if (inputRef.current || resources.length || quotesRef.current.length) composerDrafts.set(key, {text:inputRef.current,resources,quotes:quotesRef.current});
      else composerDrafts.delete(key);
      next.dispose();
    };
  },[conversationId]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const skillsEnabled=!!queue&&!disabled&&!isLoading&&!sending&&workspaceMode!=="chat";
  const skillPicker=useComposerSkills(input,setInput,textareaRef,skillsEnabled);
  useEffect(() => {
    if (parallelDraft) textareaRef.current?.focus();
  }, [parallelDraft]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoredId = useRef<string | null>(null);
  const previousTemplate = useRef<ReturnType<typeof insertSuggestion>["template"]>();
  const pendingSelection = useRef<ReturnType<typeof insertSuggestion>>();

  useEffect(() => {
    setThinking("standard");
    previousTemplate.current = undefined;
  }, [conversationId]);

  useEffect(() => {
    if (!queue || !restoredDraft || restoredId.current === restoredDraft.id) return;
    setQuotes([]);
    setInput(restoredDraft.text);
    queue.restore(restoredDraft.resources);
    restoredId.current = restoredDraft.id;
    setResourceNotice(restoredDraft.resources.length ? "已恢复当前对话绑定的附件，可调整后发送" : "");
    textareaRef.current?.focus();
  }, [queue, restoredDraft]);

  useEffect(() => {
    if (!queue || !suggestedText) return;
    if (typeof suggestedText !== "string" && "quote" in suggestedText) {
      const excerpt = suggestedText.quote.trim();
      setQuotes(current => addQuote(current,excerpt));
      textareaRef.current?.focus({ preventScroll: true });
      onTextUsed?.();
      return;
    }
    const next = insertSuggestion(inputRef.current, suggestedText, previousTemplate.current);
    previousTemplate.current = next.template;
    pendingSelection.current = next;
    setInput(next.value);
    onTextUsed?.();
  }, [queue, onTextUsed, suggestedText]);

  useLayoutEffect(() => {
    const field = textareaRef.current;
    const next = pendingSelection.current;
    if (!field || !next || field.value !== next.value) return;
    field.focus();
    field.setSelectionRange(next.start, next.end);
    pendingSelection.current = undefined;
  }, [input, suggestedText]);

  useEffect(() => {
    if (!chatVoiceControls) return;
    return chatVoiceControls.subscribeFinal((text) => {
      setInput((current) => appendFinalTranscriptToComposer(current, text));
      textareaRef.current?.focus();
    });
  }, [chatVoiceControls]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || getComputedStyle(textarea).getPropertyValue("field-sizing") === "content") return;
    textarea.style.height = "auto";
    const compact = workspaceMode === "auto" || workspaceMode === "chat";
    const nextHeight = compact ? Math.max(24, Math.min(textarea.scrollHeight, 120)) : Math.max(36, Math.min(textarea.scrollHeight, 128));
    textarea.style.height = `${nextHeight}px`;
  }, [input, workspaceMode]);

  const hint = !disabled && !isLoading && !sending && onWorkspaceModeChange ? modeHint(input, workspaceMode) : undefined;
  const activeAttachments = queue ? attachments.filter(item => item.state !== "removed") : [];
  const pendingAttachments = activeAttachments.some(item => item.state !== "ready");
  const canSend = Boolean(queue && (input.trim() || queue.readyIds().length)) && !skillPicker.shown && !pendingAttachments && (!isLoading || allowSendWhileRunning) && !disabled && !sending;
  const send = async () => {
    if (!queue || !canSend || sendInFlight.current) return;
    const text = composeWithQuotes(input, quotes);
    sendInFlight.current = true; setSending(true); setResourceNotice("");
    try {
      const accepted = await onSend(text, queue.readyIds(), buildChatRequestOptions(modelId, adaptiveDepth(text,supportedDepth,thinking,smartDepth), workspaceMode, agentId,smartDepth));
      if (accepted === false) {
        setResourceNotice(queue.readyIds().length ? "发送未完成，附件已保留" : "发送未完成，输入已保留");
        return;
      }
      composerDrafts.delete(draftKey);
      inputRef.current = "";
      quotesRef.current = [];
      setQuotes([]);
      setInput(""); queue.snapshot().forEach(item => queue.remove(item.id));
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    } catch { setResourceNotice("发送或资源绑定失败，附件已保留，请重试"); }
    finally { sendInFlight.current = false; setSending(false); }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if(skillPicker.keydown(event))return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const addFiles = (files: File[]) => {
    if (!queue || !files.length || isLoading || sending || disabled || sendInFlight.current) return;
    try { queue.add(files); setResourceNotice(""); void queue.process(); }
    catch (error) { setResourceNotice(error instanceof Error ? error.message : "附件无效"); }
  };
  const handleFileSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    addFiles(files);
  };

  return (
    <div className="home-composer compact-composer w-full" data-workspace-mode={workspaceMode} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)); }}>
      {activeAttachments.length > 0 && <div className="composer-attachments">
        <ResourceAttachments items={activeAttachments} disabled={sending || isLoading} onRetry={id => { void queue?.retry(id); }} onRemove={id => queue?.remove(id)}/>
      </div>}
      {hint && <div className="turn-mode-hint" role="status"><span>{hint}</span>
        <button type="button" disabled={modeChanging} onClick={()=>void onWorkspaceModeChange?.("auto").then(()=>textareaRef.current?.focus()).catch(()=>undefined)}>切换到自动</button>
      </div>}
      {(resourceNotice || modeError) && <div className="composer-feedback">
        {resourceNotice && <p className="text-caption text-[var(--text-muted)]" role="status">{resourceNotice}</p>}
        {modeError && <p className="text-caption text-[var(--danger)]" role="alert">{modeError}</p>}
      </div>}
      <div className="composer-card conversation-composer-inner">
        {quotes.length > 0 && <ComposerQuotes quotes={quotes} onChange={setQuotes} disabled={sending || disabled}
          focusInput={() => textareaRef.current?.focus({preventScroll:true})}/>}
        <div className="composer-mode-slot"><WorkspaceModeControl mode={workspaceMode} onChange={onWorkspaceModeChange} disabled={isLoading || sending || modeChanging} /></div>
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => {setInput(event.target.value);skillPicker.change(event.target.value,event.target.selectionStart);}}
          onBlur={skillPicker.dismiss}
          aria-controls={skillPicker.shown?skillPicker.listId:undefined}
          aria-activedescendant={skillPicker.optionId}
          aria-autocomplete={skillPicker.shown?"list":undefined}
          onKeyDown={handleKeyDown}
          onPaste={event => { const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/")); if (files.length) { event.preventDefault(); addFiles(files); } }}
          placeholder={quotes.length ? "关于引用的内容，想追问什么？" : parallelDraft ? "描述另一件要做的事…" : isLoading && acceptsSteering ? "补充给当前任务：… 或查询进度" : workspaceMode === "auto" ? "聊聊想法，或交给小涟一件事…" : workspaceMode === "chat" ? "和小涟聊聊…" : workspaceMode === "work" ? "描述你希望完成的工作…" : "写下想法，开始创造…"}
          aria-label="聊天输入"
          rows={1}
          disabled={(isLoading && !allowSendWhileRunning) || disabled}
          title={skillsEnabled?"输入 / 选择技能 · Enter 发送 · Shift + Enter 换行":"Enter 发送 · Shift + Enter 换行"}
          className="composer-textarea"
        />
        {skillPicker.menu}
        <div className="composer-actions">
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelected}/>
          <ComposerExtras key={conversationId??"new"} attach={()=>fileInputRef.current?.click()}
            skill={skillsEnabled?skillPicker.start:undefined}
            blocked={!queue||isLoading||sending||disabled||activeAttachments.length>=MAX_ATTACHMENTS}
            voiceBusy={!!chatVoiceControls&&!["idle","error"].includes(chatVoiceControls.status)}
            capture={screenCaptureAvailable()?()=>setCaptureOpen(true):undefined} call={onRequestGlobalVoiceSession}
            insert={text=>{setInput(current=>appendFinalTranscriptToComposer(current,text));textareaRef.current?.focus()}}/>
          <ChatVoiceInput controls={chatVoiceControls}/>
          <ComposerModelControls conversationId={conversationId} modelId={modelId} agentId={agentId} thinking={adaptiveDepth(input,supportedDepth,thinking,smartDepth)} automatic={smartDepth} setAutomatic={setSmartDepth} setSupported={setSupportedDepth} disabled={isLoading || sending} onModel={setModelId} onAgent={setAgentId} onThinking={setThinking}/>
          <ApprovalModeControl disabled={isLoading || sending}/>
          {isLoading && <Button type="button" className={allowSendWhileRunning ? "composer-control" : "composer-send"} iconOnly size="sm" variant="danger" onClick={onStop} title="停止执行" aria-label="停止执行"><Square size={16}/></Button>}
          {(!isLoading || allowSendWhileRunning) && <Button type="button" className="composer-send" iconOnly size="sm" loading={sending} loadingLabel="正在提交" onClick={() => void send()} disabled={!canSend || sending} title="发送消息" aria-label="发送消息"><ArrowUp size={19} strokeWidth={2.4}/></Button>}
        </div>
      {captureOpen && <ScreenCaptureDialog onClose={() => setCaptureOpen(false)} onAttach={file => addFiles([file])} />}
      </div>
    </div>
  );
}
