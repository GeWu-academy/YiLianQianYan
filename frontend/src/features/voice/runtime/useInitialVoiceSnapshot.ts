import { useEffect } from "react";
import { getVoiceSession, getPresence, type VoiceRuntimeSnapshot, type PresenceSnapshot } from "../../../api/voice";
import { normalizeSnapshot } from "../model/projection";

export function useInitialVoiceSnapshot(
  receive: (snapshot: VoiceRuntimeSnapshot | null, presence: PresenceSnapshot | null) => void,
) {
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([getVoiceSession(controller.signal), getPresence(controller.signal)])
      .then(([snapshot, presence]) => {
        if (!controller.signal.aborted) receive(normalizeSnapshot(snapshot), presence);
      }).catch(() => { /* Keep the current state when the service is unavailable. */ });
    return () => controller.abort();
  }, [receive]);
}
