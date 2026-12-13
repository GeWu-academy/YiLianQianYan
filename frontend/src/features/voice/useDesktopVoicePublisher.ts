import { useEffect, useRef, useState } from "react";
import { emitNative as emitTo, listenNative as listen } from "./nativeVoiceEvents";
import { createDesktopVoiceOwner, type DesktopVoiceCommand, type DesktopVoiceRuntime, type DesktopVoiceState } from "./desktopVoiceOwner";

export function useDesktopVoicePublisher(
  enabled: boolean,
  runtime: DesktopVoiceRuntime,
  state: Omit<DesktopVoiceState, "captureId">,
) {
  const latest = useRef({ runtime, state });
  latest.current = { runtime, state };
  const [owner] = useState(() => createDesktopVoiceOwner(
    () => latest.current.runtime,
    () => publish(),
    result => { void emitTo("work-chat", "desktop-voice:final", result); },
  ));
  function publish() {
    if (!owner.connected) return;
    const { session, conversationRefresh, status, volume } = latest.current.state;
    const captureId = owner.captureId;
    void emitTo("work-chat", "desktop-voice:state", {
      session, conversationRefresh, captureId, status: captureId ? status : "idle", volume: captureId ? volume : 0,
    } satisfies DesktopVoiceState);
  }
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const listener = listen<DesktopVoiceCommand>("desktop-voice:request", ({ payload }) => {
      if (active) owner.receive(payload);
    }).then(remove => {
      if (active) void emitTo("work-chat", "desktop-voice:ready");
      return remove;
    });
    return () => { active = false; void listener.then(remove => remove()); };
  }, [enabled, owner]);
  useEffect(() => {
    if (!enabled || !owner.connected) return;
    publish();
  }, [enabled, owner, state.status, state.volume, state.session, state.conversationRefresh]);
  useEffect(() => {
    if (enabled && state.conversationRefresh) {
      void emitTo("work-connectors", "desktop-voice:refresh", state.conversationRefresh);
    }
  }, [enabled, state.conversationRefresh]);
}
