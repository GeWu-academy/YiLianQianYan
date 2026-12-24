import { useCallback, useEffect, useRef, useState } from "react";
import { getProactive, type Snapshot } from "../../api/proactive";
import { day, type Day, type Edit } from "./day";

interface Options {
  includeGoals?: boolean;
  editing?: boolean;
  onSwitch: () => void;
}

export function useDayPlan({ includeGoals = false, editing = false, onSwitch }: Options) {
  const [view, setView] = useState<Day>();
  const [goals, setGoals] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const sending = useRef(false);

  const read = useCallback(async () => {
    if (sending.current) return;
    const request = ++sequence.current;
    try {
      const [next, work] = await Promise.all([day(), includeGoals ? getProactive() : undefined]);
      if (sequence.current === request) {
        setView(next);
        setGoals(work);
        setError("");
      }
    } catch (reason) {
      if (sequence.current === request) setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [includeGoals]);

  useEffect(() => {
    const switchProfile = () => {
      setView(undefined);
      setGoals(undefined);
      setError("");
      setBusy(false);
      sending.current = false;
      onSwitch();
      void read();
    };
    void read();
    window.addEventListener("yilian:profile-transition", switchProfile);
    return () => {
      ++sequence.current;
      window.removeEventListener("yilian:profile-transition", switchProfile);
    };
  }, [onSwitch, read]);

  useEffect(() => {
    if (editing) return;
    const refresh = () => { if (!document.hidden) void read(); };
    const timer = window.setInterval(refresh, 60000);
    const channel=window.__TAURI_INTERNALS__ ? new BroadcastChannel("yilian:plan-updates") : null;
    if(channel) channel.onmessage=refresh;
    window.addEventListener("focus", refresh);
    window.addEventListener("yilian:plan-changed",refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      channel?.close();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("yilian:plan-changed",refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [read, editing]);

  async function save(input: Edit) {
    if (!view || sending.current) return;
    const request = ++sequence.current;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await day({ ...input, revision: view.revision });
      if (request !== sequence.current) return;
      setView(next);
      return next;
    } catch (reason) {
      if (request === sequence.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === sequence.current) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  return { view, goals, busy, error, read, save, clearError: () => setError("") };
}
