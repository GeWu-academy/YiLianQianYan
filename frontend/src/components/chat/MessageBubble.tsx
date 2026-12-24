import BrowserActivity from "./BrowserActivity";
import { Link } from "react-router-dom";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { BellPlus, Check, ChevronDown, CircleAlert, Copy, GitBranch, Quote, Trash2, Undo2, Volume2 } from "lucide-react";
import type { Message } from "../../types";
import ToolCallCard, { ToolResultContent } from "./ToolCallCard";
import ConversationMarkdown from "./ConversationMarkdown";
import MessageProcess from "./MessageProcess";
import WebpagePreviews, {previewLinks} from "./WebpagePreviews";
import ReplyImagePreviews, { type OpenReplyImage, type ReplyImage } from "./ReplyImagePreviews";
import { ResourceCards } from "../../features/resources/ResourceCard";
import { replyWebSources, ReplySourcesList } from "./ReplyWebSources";
import { replyDeliverables, quoteLabel } from "./replyDeliverables";
import InteractiveAnswer from "./InteractiveAnswer";
import { RichReply, hasRichFence } from "./RichContent";
import SaveAnswerToPage from "./SaveAnswerToPage";
import { selectedPassage } from "./SelectionActions";
import { MessageAnnotations } from "./MessageAnnotations";
import { splitQuotedMessage } from "./composerSuggestion";

const MemoryReceipt=lazy(()=>import("./MemoryReceipt"));

const FollowUp = lazy(()=>import("./ChatFollowUp"));

function UserMessageText({ content }: { content: string }) {
  const followUp = splitQuotedMessage(content);
  return <>
    {followUp && <details className="sent-quotes">
      <summary>
        <Quote size={14} aria-hidden="true" />
        <strong>{followUp.quotes.length > 1 ? followUp.quotes.length + " 段引用" : "引用"}</strong>
        <span>{quoteLabel(followUp.quotes[0])}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      {followUp.quotes.map((text, i) => <blockquote key={i}>{quoteLabel(text)}</blockquote>)}
    </details>}
    <p className="whitespace-pre-wrap break-words">{followUp?.question ?? content}</p>
  </>;
}

export interface MessageBubbleProps {
  message: Message;
  conversationId?: string | null;
  images?: readonly ReplyImage[];
  onOpenImage?: OpenReplyImage;
  /** TTS stays a deliberate user gesture and is supplied by GlobalVoiceHost. */
  onSpeak?: (text: string) => void;
  onRollback?: (message: Message) => void;
  onDelete?: (message: Message) => void;
  onBranch?: (message: Message) => void;
  onQuote?: (text:string)=>void;
  actionsDisabled?: boolean;
}

export function areMessageBubblePropsEqual(
  previous: MessageBubbleProps,
  next: MessageBubbleProps,
) {
  return (
    previous.message === next.message &&
    previous.conversationId === next.conversationId &&
    previous.images === next.images &&
    previous.onOpenImage === next.onOpenImage &&
    previous.onSpeak === next.onSpeak &&
    previous.onRollback === next.onRollback &&
    previous.onDelete === next.onDelete &&
    previous.onBranch === next.onBranch &&
    previous.onQuote === next.onQuote &&
    previous.actionsDisabled === next.actionsDisabled
  );
}

function MessageBubble({ message, conversationId, images, onOpenImage, onSpeak, onRollback, onDelete, onBranch, onQuote, actionsDisabled = false }: MessageBubbleProps) {
  const origin = useMemo(()=>conversationId ? {
    conversation:conversationId,message:message.id,created:message.created_at,quote:actionsDisabled?undefined:onQuote
  } : undefined,[conversationId,message.id,message.created_at,onQuote,actionsDisabled]);
  const isUser = message.role === "user";
  const isTool = message.role === "tool";
  const [followText, follow] = useState<string>();
  const [copyStatus, setCopyStatus] = useState<"idle" | "success" | "error">("idle");
  const directLinks=useMemo(()=>new Set(previewLinks(message.process?.tools,images).keys()),[message.process,images]);
  const sources = useMemo(() => replyWebSources(message.process?.tools ?? []), [message.process]);
  const {files,pages}=useMemo(()=>{
    const all=replyDeliverables(message);
    return {files:all.filter(file=>!file.interactivePage),pages:all.filter(file=>file.interactivePage)};
  },[message]);

  if (message.reply) {
    const {title, answer} = message.reply;
    return <article className="reply-receipt" tabIndex={-1} data-message-id={message.id} data-annotatable={Boolean(conversationId && answer)} aria-label={answer === null ? "已停止的提问" : "已回答的问题"}>
      <div>{title}</div>
      <p>{answer === null ? "已停止本轮" : answer}</p>
      {conversationId && <MessageAnnotations id={message.id} />}
    </article>;
  }
  if (isTool) {
    return message.content?.startsWith("data:image/") ? (
      <div className="mb-4 max-w-[820px]">
        <ToolResultContent result={message.content} />
      </div>
    ) : null;
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

  const copy = async (button: HTMLButtonElement) => {
    try {
      const answer = button.closest(".conversation-message-assistant")!;
      await navigator.clipboard.writeText(selectedPassage(answer)?.text ?? message.content ?? "");
      setCopyStatus("success");
      window.setTimeout(() => setCopyStatus("idle"), 1500);
    } catch {
      setCopyStatus("error");
      window.setTimeout(() => setCopyStatus("idle"), 2000);
    }
  };

  return (
    <article data-message-id={message.id} data-annotatable={Boolean(conversationId && (isUser || message.role === "assistant"))}
      tabIndex={-1} className="conversation-message group mb-5 animate-msg-in">
      <div
        className={
          "conversation-message-row flex items-start gap-2.5 " +
          (isUser ? "justify-end" : "justify-start")
        }
      >
        <div className={"conversation-message-stack " + (isUser ? "conversation-message-stack-user" : "conversation-message-stack-assistant")}>
          {isUser&&message.attachments?.length?<div className="conversation-message-attachments"><ResourceCards files={message.attachments}/></div>:null}
        {!(isUser && !message.content && message.attachments?.length) && <div
          className={
            "conversation-message-content relative min-w-0 text-sm leading-7 " +
            (isUser
              ? "conversation-message-user max-w-[720px] rounded-2xl rounded-br-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-[var(--text-primary)] shadow-sm"
              : "conversation-message-assistant max-w-[820px] rounded-2xl rounded-tl-md border border-[var(--border-soft)] bg-[var(--surface-solid)] px-4 py-3 text-[var(--text-primary)] shadow-card-token")
          }
        >
          {!isUser && <MessageProcess process={message.process} answer={message.content}/>}
          {files.length>0 && <ResourceCards files={files}/>}
          {isUser ? (
            message.content && <UserMessageText content={message.content} />
          ) : conversationId && hasRichFence(message.content)
            ? <RichReply key={conversationId + ":" + message.id} conversation={conversationId} message={message.id} text={message.content} sources={sources} inlineIds={pages.map(page=>page.id)}/>
            : <ConversationMarkdown text={message.content} sources={sources} origin={origin} directLinks={directLinks}/>}
          {pages.map(file=><InteractiveAnswer key={file.id} file={file} onQuote={onQuote} disabled={actionsDisabled}/>)}
          {!isUser && message.process?.tools.some(call=>call.name==="save_memory"||call.name==="update_memory") &&
            <Suspense fallback={null}><MemoryReceipt calls={message.process.tools}/></Suspense>}
          {!isUser && message.process?.tools.some(call=>call.name==="schedule_todo"&&
            (call.execution ? call.execution.status==="success" : /^(?:已加入(?:今日计划|待办)|已更新待办提醒|这条待办已在(?:今日计划|清单)中)/.test(call.result??""))) &&
            <Link to="/today?view=agenda" className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-sm font-medium text-[var(--accent-soft-fg)] hover:underline">
              <BellPlus size={15}/>查看待办和提醒
            </Link>}
          {!isUser && <BrowserActivity calls={message.process?.tools} images={images} onOpen={onOpenImage}/>}
          {!isUser && <WebpagePreviews conversation={conversationId} calls={message.process?.tools} images={images}/>}
          {!isUser && sources.size>0 && <ReplySourcesList sources={sources}/>}
          {!isUser && <ReplyImagePreviews images={images?.filter(image=>!image.browser&&!image.webCallId)} onOpen={onOpenImage} />}
          {!isUser && (message.content || images?.length) && (
            <div className="conversation-message-actions mt-3 flex flex-wrap items-center gap-1" role="group" aria-label="回答操作">
              {onQuote&&message.content.trim()&&<button type="button" disabled={actionsDisabled} aria-label="引用追问"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
                title="引用选中的段落，未选中时引用整条回答"
                onMouseDown={event=>event.preventDefault()}
                onClick={event=>{
                  const answer = event.currentTarget.closest(".conversation-message-assistant")!;
                  const selection = selectedPassage(answer);
                  if (selection) window.getSelection()?.removeAllRanges();
                  onQuote(selection?.text ?? message.content);
                }}>
                <Quote size={14} aria-hidden="true"/>追问
              </button>}
              {conversationId && <SaveAnswerToPage conversation={conversationId} message={message.id}
                imageIds={images?.filter(image=>!image.browser&&!image.webCallId).map(image => image.resourceId)} disabled={actionsDisabled} />}
              {conversationId && message.content.trim() && <button type="button" disabled={actionsDisabled}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs disabled:opacity-50"
                title="把选中的片段或这条回答交给小涟跟进" aria-label="跟进这条回答"
                onMouseDown={event=>event.preventDefault()}
                onClick={event=>{
                  const answer=event.currentTarget.closest(".conversation-message-assistant")!;
                  follow(selectedPassage(answer)?.text ?? message.content);
                  window.getSelection()?.removeAllRanges();
                }}><BellPlus size={14} aria-hidden="true"/>跟进</button>}
              {conversationId && followText && <Suspense fallback={<span role="status">正在打开…</span>}>
                <FollowUp conversation={conversationId} message={{...message,content:followText}} close={()=>follow(undefined)}/>
              </Suspense>}
              {onBranch && <button type="button" onClick={()=>onBranch(message)} disabled={actionsDisabled}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-soft)] bg-[var(--surface-solid)] px-2 py-1.5 text-xs text-[var(--accent-soft-fg)] disabled:opacity-50"
                title="保留当前路径，从这条回答新建分支" aria-label="从这条回答新建分支"><GitBranch className="h-3.5 w-3.5"/>新建分支</button>}
              <button
                type="button"
                onClick={() => onSpeak?.(message.content)}
                disabled={!onSpeak}
                className="rounded-md border border-[var(--border-soft)] bg-[var(--surface-solid)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                title="朗读回答"
                aria-label="朗读回答"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={event=>event.preventDefault()}
                onClick={event => void copy(event.currentTarget)}
                className="flex items-center gap-1 rounded-md border border-[var(--border-soft)] bg-[var(--surface-solid)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title={copyStatus === "success" ? "已复制" : copyStatus === "error" ? "复制失败" : "复制选中内容，未选中时复制整条回答"}
                aria-label={copyStatus === "success" ? "已复制" : copyStatus === "error" ? "复制失败" : "复制回答"}
              >
                {copyStatus === "success" ? <Check className="h-3.5 w-3.5 text-[var(--success)]" />
                  : copyStatus === "error" ? <CircleAlert className="h-3.5 w-3.5 text-[var(--danger)]" />
                  : <Copy className="h-3.5 w-3.5" />}
                <span className="sr-only" role="status">{copyStatus === "success" ? "已复制" : copyStatus === "error" ? "复制失败" : ""}</span>
              </button>
              {onDelete && <button
                type="button"
                onClick={() => onDelete(message)}
                disabled={actionsDisabled}
                className="rounded-md border border-[var(--border-soft)] bg-[var(--surface-solid)] p-1.5 text-[var(--text-muted)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
                title="删除这条回答"
                aria-label="删除这条回答"
              ><Trash2 className="h-3.5 w-3.5" /></button>}
            </div>
          )}
        </div>}
        {conversationId && <MessageAnnotations id={message.id} />}
        </div>
      </div>

      {isUser && (onRollback || onDelete) && <div className="conversation-message-actions mt-2 flex justify-end gap-1" role="group" aria-label="用户消息操作">
        {onRollback && <button
          type="button"
          onClick={() => onRollback(message)}
          disabled={actionsDisabled}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          title="回退到这条消息之前，并恢复到输入框"
          aria-label="回退这条消息"
        ><Undo2 className="h-3.5 w-3.5" /><span>回退</span></button>}
        {onDelete && <button
          type="button"
          onClick={() => onDelete(message)}
          disabled={actionsDisabled}
          className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
          title="只删除这条消息"
          aria-label="删除这条消息"
        ><Trash2 className="h-3.5 w-3.5" /></button>}
      </div>}

      {toolCalls.length > 0 && (
        <div className="conversation-tool-calls mt-3 max-w-[900px]">
          {toolCalls.map((toolCall) => (
            <ToolCallCard key={toolCall.toolCallId} {...toolCall} compact />
          ))}
        </div>
      )}
    </article>
  );
}

export default memo(MessageBubble, areMessageBubblePropsEqual);
