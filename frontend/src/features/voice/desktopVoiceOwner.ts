import type { ConversationalAnchor, GlobalVoiceSession } from "../../api/voice";
import type { ConversationRefreshSignal, GlobalVoiceContextPatch } from "./model/types";
import type { CaptureStatus } from "./useVoiceCapture";

export type DesktopVoiceRequest =
  | { kind: "sync" | "closed" }
  | { kind: "context"; anchor: ConversationalAnchor | null }
  | { kind: "start"; captureId: string; anchor: ConversationalAnchor | null }
  | { kind: "stop" | "cancel"; captureId: string }
  | { kind: "call"; anchor?: ConversationalAnchor }
  | { kind: "speak"; text: string };

export interface DesktopVoiceCommand {
  source: string;
  request: DesktopVoiceRequest;
}

export interface DesktopVoiceState {
  captureId: string | null;
  status: CaptureStatus;
  volume: number;
  session: GlobalVoiceSession | null;
  conversationRefresh: ConversationRefreshSignal | null;
}

export type DesktopDraftResult = { captureId: string; text: string } | { captureId: string; error: string };

export interface DesktopVoiceRuntime {
  updateContext: (patch: GlobalVoiceContextPatch) => void;
  start: (deliver: (text: string) => void, finish: (error?: string) => void) => Promise<boolean>;
  stop: () => void;
  cancel: () => void;
  call: (anchor?: ConversationalAnchor) => void;
  speak: (text: string) => void;
}

export function createDesktopVoiceOwner(
  runtime: () => DesktopVoiceRuntime,
  publish: () => void,
  final: (result: DesktopDraftResult) => void,
) {
  let draft: { id: string; conversation: string | null } | null = null;
  let connected = false;
  function cancelDraft() {
    if (!draft) return;
    draft = null;
    runtime().cancel();
  }
  function selectConversation(anchor: ConversationalAnchor | null) {
    if (draft && draft.conversation !== (anchor?.conversation_id ?? null)) cancelDraft();
    runtime().updateContext({
      focused_surface: "conversation", conversational_anchor: anchor, anchor_action: "replace", active_task: null,
    });
  }
  function receive({ source, request }: DesktopVoiceCommand) {
    if (request.kind === "speak" && (source === "work-settings" || source === "work-chat")) {
      runtime().speak(request.text);
      return;
    }
    if (source !== "work-chat") return;
    connected = request.kind !== "closed";
    switch (request.kind) {
      case "closed":
        cancelDraft();
        runtime().updateContext({ focused_surface: "workspace", conversational_anchor: null, anchor_action: "replace" });
        break;
      case "sync":
        publish();
        break;
      case "context":
        selectConversation(request.anchor);
        break;
      case "start": {
        if (draft?.id === request.captureId) return;
        cancelDraft();
        selectConversation(request.anchor);
        const next = { id: request.captureId, conversation: request.anchor?.conversation_id ?? null };
        draft = next;
        const failed = (message: string) => {
          if (draft !== next) return;
          draft = null;
          final({ captureId: next.id, error: message });
        };
        void runtime().start(text => {
          if (draft !== next) return;
          draft = null;
          final({ captureId: next.id, text });
        }, error => failed(error ?? "本次听写已结束，请重新开始。")).then(started => {
          if (!started) failed("暂时无法开始听写，请检查语音配置或结束当前通话后重试。");
        }).catch(error => failed(String(error)));
        break;
      }
      case "stop":
        if (draft?.id === request.captureId) runtime().stop();
        break;
      case "cancel":
        if (draft?.id === request.captureId) cancelDraft();
        break;
      case "call":
        cancelDraft();
        runtime().call(request.anchor);
        break;
    }
  }
  return {
    receive,
    get connected() { return connected; },
    get captureId() { return draft?.id ?? null; },
  };
}
