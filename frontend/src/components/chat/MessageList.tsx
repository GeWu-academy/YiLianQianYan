import {updatePreview} from "./sessionPreview";
import BrowserActivity from "./BrowserActivity";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { listConversationOutputs } from "../../api/conversationOutputs";
import type { Message, ToolCallRecord } from "../../types";
import { teamAnswer } from "../../features/execution/conversationProcess";
import { MESSAGE_LIST_VIEWPORT_CLASS_NAME } from "../layout/workspaceLayout";
import Modal from "../ui/Modal";
import type {RecoveryActions} from "./TurnRecovery";
import MessageProcess from "./MessageProcess";
import MessageBubble from "./MessageBubble";
import SelectionActions from "./SelectionActions";
import { AnnotationProvider } from "./MessageAnnotations";
import WebpagePreviews from "./WebpagePreviews";
import ReplyImagePreviews, { type ReplyImage } from "./ReplyImagePreviews";
import StreamingText from "./StreamingText";
import { streamingRichMarkdown } from "./RichContent";

export interface StreamingState {
  content: string;
  reasoning?: string;
  toolCalls: ToolCallRecord[];
}

interface MessageListProps {
  conversationId: string | null;
  messages: Message[];
  streaming: StreamingState | null;
  scrollContainerRef: React.RefObject<HTMLDivElement>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  error?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  recovery?: RecoveryActions;
  onLocateMessage?: () => void;
  onSpeak?: (text: string) => void;
  onRollback?: (message: Message) => void;
  onDelete?: (message: Message) => void;
  onBranch?: (message: Message) => void;
  onQuote?: (text:string)=>void;
  actionsDisabled?: boolean;
  persistedMessageIds?: ReadonlySet<string>;
}

const TurnRecovery = lazy(()=>import("./TurnRecovery"));

export default function MessageList({
  conversationId,
  messages,
  streaming,
  scrollContainerRef,
  onScroll,
  error,
  onRetry,
  retryLabel,
  recovery,
  onLocateMessage,
  onSpeak,
  onRollback,
  onDelete,
  onBranch,
  onQuote,
  actionsDisabled,
  persistedMessageIds,
}: MessageListProps) {
  useEffect(()=>{
    if(!conversationId)return;
    const last=[...messages].reverse().find(m=>m.role==="assistant"||m.role==="user");
    if(last?.content)updatePreview(conversationId,last.content);
    else if(!messages.length)updatePreview(conversationId,"");
  },[conversationId,messages]);
  const [loadedImages, setLoadedImages] = useState<{
    conversationId: string;
    byCall: Map<string, ReplyImage>;
  } | null>(null);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);
  const openImage = useCallback((title: string, blob: Blob) => {
    setPreview({ title, url: URL.createObjectURL(blob) });
  }, []);
  useEffect(() => setPreview(null), [conversationId]);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);
  const { messageByCall, savedImageCalls } = useMemo(() => {
    const owners = new Map<string, string>();
    const calls = [];
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      for (const tool of message.process?.tools ?? []) {
        if (tool.name === "open_url" || tool.name === "image_generation" || tool.name === "visible_browser_capture") {
          owners.set(tool.toolCallId, message.id);
          calls.push(`${tool.toolCallId}:${tool.execution?.status ?? ""}`);
        }
      }
    }
    return { messageByCall: owners, savedImageCalls: calls.join("\n") };
  }, [messages]);
  const completedImageCalls = streaming?.toolCalls.filter(tool =>
    (tool.name === "open_url" || tool.name === "image_generation" || tool.name === "visible_browser_capture") && (tool.status === "success" || tool.status === "error")
  ) ?? [];
  const liveImageCalls = completedImageCalls.map(tool => tool.toolCallId).join("\n");

  useEffect(() => {
    if (!conversationId || (!savedImageCalls && !liveImageCalls)) return;
    const controller = new AbortController();
    void listConversationOutputs(conversationId, controller.signal).then(outputs => {
      if (controller.signal.aborted) return;
      const byCall = new Map<string, ReplyImage>();
      for (const output of outputs) {
        if (output.kind === "image" && output.status === "ready" && output.tool_call_id && output.resource_id) {
          byCall.set(output.tool_call_id, { id: output.id, resourceId: output.resource_id, title: output.title, browser:output.source_tool==="visible_browser_capture",webCallId:output.source_tool==="open_url"?output.tool_call_id:undefined });
        }
      }
      setLoadedImages({ conversationId, byCall });
    }).catch(() => {
      // Conversation replies remain readable if the separate outputs request fails.
    });
    return () => controller.abort();
  }, [conversationId, savedImageCalls, liveImageCalls]);

  const imagesByCall = loadedImages && loadedImages.conversationId === conversationId ? loadedImages.byCall : undefined;
  const imagesByMessage = useMemo(() => {
    const grouped = new Map<string, ReplyImage[]>();
    for (const [callId, messageId] of messageByCall) {
      const image = imagesByCall?.get(callId);
      if (image) {
        const images = grouped.get(messageId) ?? [];
        images.push(image);
        grouped.set(messageId, images);
      }
    }
    return grouped;
  }, [imagesByCall, messageByCall]);
  const streamingImages = completedImageCalls.flatMap(tool => {
    const image = imagesByCall?.get(tool.toolCallId);
    return image && !messageByCall.has(tool.toolCallId) ? [image] : [];
  });

  return (
    <div
      ref={scrollContainerRef}
      onScroll={onScroll}
      className={`${MESSAGE_LIST_VIEWPORT_CLASS_NAME} conversation-message-list`}
    >
      <AnnotationProvider key={conversationId} conversation={conversationId}>
      <SelectionActions viewport={scrollContainerRef} onQuote={actionsDisabled ? undefined : onQuote}
        persistedMessageIds={persistedMessageIds} />
      <div className="message-column conversation-message-list-inner">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            conversationId={persistedMessageIds && !persistedMessageIds.has(message.id) ? null : conversationId}
            images={imagesByMessage.get(message.id)}
            onOpenImage={openImage}
            onSpeak={onSpeak}
            onRollback={onRollback}
            onDelete={onDelete}
            onBranch={onBranch}
            onQuote={onQuote}
            actionsDisabled={actionsDisabled || Boolean(persistedMessageIds && !persistedMessageIds.has(message.id))}
          />
        ))}

        {streaming && (
          <div className="conversation-streaming-state mb-4 animate-msg-in">
            <MessageProcess streaming process={{ reasoning: streaming.reasoning, tools: streaming.toolCalls.map(record => ({ ...record, execution: record })) }}/>

            {streaming.content && (
              <div className="conversation-streaming-message conversation-message-assistant min-w-0 max-w-[820px] rounded-2xl rounded-tl-md border border-[var(--border-soft)] bg-[var(--surface-solid)] p-4 text-[var(--text-primary)]">
                <StreamingText text={streamingRichMarkdown(teamAnswer(streaming.content, streaming.toolCalls, true))} />
              </div>
            )}
            <BrowserActivity calls={streaming.toolCalls.map(execution=>({...execution,execution}))} images={streamingImages} onOpen={openImage}/>
            <WebpagePreviews conversation={conversationId} calls={streaming.toolCalls.map(execution=>({...execution,execution}))} images={streamingImages}/>
            <ReplyImagePreviews images={streamingImages.filter(image=>!image.browser&&!image.webCallId)} onOpen={openImage} />

            {!streaming.content && !streaming.reasoning && streaming.toolCalls.length === 0 && (
              <div className="conversation-streaming-wait flex items-center gap-3 px-1 py-3" aria-label="正在生成">
                <span className="text-xs text-[var(--text-secondary)]">
                  {messages[messages.length - 1]?.reply?.answer ? "已收到回答，小涟正在继续…" : "正在接收小涟的回复…"}
                </span>
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent-primary)]" />
              </div>
            )}
          </div>
        )}

        {error && <Suspense fallback={<p className="conversation-error-notice" role="status">正在整理执行结果…</p>}>
          <TurnRecovery key={conversationId} error={error} messages={messages} onRetry={onRetry} recovery={recovery} onLocateMessage={onLocateMessage} retryLabel={retryLabel}/>
        </Suspense>}
      </div>
      </AnnotationProvider>
      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title="生成图片预览" size="xl">
        {preview && <img src={preview.url} alt={preview.title} className="mx-auto block max-h-[70dvh] max-w-full object-contain" />}
      </Modal>
    </div>
  );
}
