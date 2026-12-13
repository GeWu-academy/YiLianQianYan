import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ConversationalAnchor } from "../../api/voice";
import { showToast } from "../../components/ui/CyreneToast";
import GlobalVoiceHost from "../../features/voice/GlobalVoiceHost";
import { GlobalVoiceContextBridge, mergeVoiceContext } from "../../features/voice/context/VoiceContext";
import type { DesktopDraftResult, DesktopVoiceRequest, DesktopVoiceState } from "../../features/voice/desktopVoiceOwner";
import { contextFromSession } from "../../features/voice/model/projection";
import type { ConversationRefreshSignal, GlobalVoiceContextPatch, GlobalVoiceHostProps } from "../../features/voice/model/types";
import type { ChatVoiceControls } from "../../features/voice/ChatVoiceInput";
import { currentDesktopWindowModule, isNativeDesktop } from "./desktopWindows";

function request(command: DesktopVoiceRequest) {
  return invoke<void>("desktop_voice_request", { request: command });
}

function report(error: unknown) {
  showToast(`桌面语音连接失败：${String(error)}`, "error");
}

function DesktopVoiceProxy({ module, children, contextPatch }: GlobalVoiceHostProps & { module: string }) {
  const [context, setContext] = useState(() => mergeVoiceContext(contextFromSession(null), contextPatch ?? {}));
  const browsing = useRef(context);
  const captureId = useRef<string | null>(null);
  const subscribers = useRef(new Set<(text: string) => void>());
  const [state, setState] = useState<DesktopVoiceState | null>(null);
  const [refresh, setRefresh] = useState<ConversationRefreshSignal | null>(null);
  const updateContext = useCallback((patch: GlobalVoiceContextPatch) => {
    const previous = browsing.current;
    const next = mergeVoiceContext(previous, patch);
    browsing.current = next;
    setContext(next);
    if (module === "chat" && patch.conversational_anchor !== undefined) {
      if (previous.conversational_anchor?.conversation_id !== next.conversational_anchor?.conversation_id) {
        captureId.current = null;
      }
      void request({ kind: "context", anchor: next.conversational_anchor }).catch(report);
    }
  }, [module]);
  useEffect(() => {
    if (contextPatch) updateContext(contextPatch);
  }, [contextPatch?.focused_surface, contextPatch?.conversational_anchor, contextPatch?.active_task, updateContext]);

  useEffect(() => {
    let active = true;
    const releases: (() => void)[] = [];
    function keep(remove: () => void) { if (active) releases.push(remove); else remove(); }
    const synchronize = async () => {
      if (!active) return;
      await request({ kind: "context", anchor: browsing.current.conversational_anchor });
      if (active) await request({ kind: "sync" });
    };
    if (module === "chat") {
      void Promise.all([
        listen<DesktopVoiceState>("desktop-voice:state", ({ payload }) => {
          if (!active) return;
          setState(payload);
        }).then(keep),
        listen<DesktopDraftResult>("desktop-voice:final", ({ payload }) => {
          if (!active || payload.captureId !== captureId.current) return;
          captureId.current = null;
          if ("error" in payload) showToast(payload.error, "error");
          else for (const listener of subscribers.current) listener(payload.text);
          setState(current => current && { ...current, captureId: null, status: "idle", volume: 0 });
        }).then(keep),
        listen("desktop-voice:ready", () => { void synchronize().catch(report); }).then(keep),
      ]).then(synchronize).catch(report);
    } else if (module === "connectors") {
      void listen<ConversationRefreshSignal>("desktop-voice:refresh", ({ payload }) => {
        if (active) setRefresh(payload);
      }).then(keep).catch(report);
    }
    return () => { active = false; releases.forEach(remove => remove()); };
  }, [module]);

  const start = useCallback(() => {
    if (captureId.current) return;
    const id = crypto.randomUUID();
    captureId.current = id;
    setState(current => current && { ...current, captureId: id, status: "acquiring", volume: 0 });
    void request({ kind: "start", captureId: id, anchor: browsing.current.conversational_anchor }).catch(error => {
      if (captureId.current === id) {
        captureId.current = null;
        setState(current => current && { ...current, captureId: null, status: "error", volume: 0 });
      }
      report(error);
    });
  }, []);
  const stop = useCallback(() => {
    if (captureId.current) void request({ kind: "stop", captureId: captureId.current }).catch(report);
  }, []);
  const cancel = useCallback(() => {
    if (!captureId.current) return;
    void request({ kind: "cancel", captureId: captureId.current }).catch(report);
    captureId.current = null;
    setState(current => current && { ...current, captureId: null, status: "idle", volume: 0 });
  }, []);
  const subscribeFinal = useCallback((listener: (text: string) => void) => {
    subscribers.current.add(listener);
    return () => { subscribers.current.delete(listener); };
  }, []);
  const ownsCapture = Boolean(captureId.current && state?.captureId === captureId.current);
  const controls = useMemo<ChatVoiceControls | null>(() => module === "chat" && state ? {
    status: ownsCapture ? state.status : "idle", volume: ownsCapture ? state.volume : 0,
    start, stop, cancel, subscribeFinal,
  } : null, [module, state, ownsCapture, start, stop, cancel, subscribeFinal]);
  const requestCall = useCallback((anchor?: ConversationalAnchor) => {
    if (module !== "chat") return;
    cancel();
    void request({ kind: "call", anchor }).catch(report);
  }, [module, cancel]);
  const speak = useCallback((text: string) => {
    if (module === "chat" || module === "settings") void request({ kind: "speak", text }).catch(report);
  }, [module]);
  return <GlobalVoiceContextBridge.Provider value={{
    context, conversationRefresh: state?.conversationRefresh ?? refresh, session: state?.session ?? null,
    updateContext, chatVoiceControls: controls, requestGlobalVoiceSession: requestCall, speakAssistantMessage: speak,
  }}><div className="global-voice-host">{children}</div></GlobalVoiceContextBridge.Provider>;
}

export function DesktopVoiceHost(props: GlobalVoiceHostProps) {
  const module = currentDesktopWindowModule();
  return module ? <DesktopVoiceProxy {...props} module={module} />
    : <GlobalVoiceHost {...props} desktopOwner={isNativeDesktop()} />;
}

export default DesktopVoiceHost;
