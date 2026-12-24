import { createContext, useCallback, useEffect, useRef, useState } from "react";
import {
  getSnapshot,
  getWindowState,
  onWorkbenchChange,
  WorkbenchError,
  type ChangeReason,
  type DesktopPlan,
  type Snapshot,
} from "./desktopWorkbenchApi";

export const AgendaSaved = createContext<(scope: string, plan: DesktopPlan) => void>(() => {});

export function useWorkbenchSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [windowState, setWindowState] = useState<Awaited<ReturnType<typeof getWindowState>> | null>(null);
  const [error, setError] = useState("");
  const [subscriptionAttempt, setSubscriptionAttempt] = useState(0);
  const disconnected = useRef(false);
  const version = useRef(0);
  const live = useRef(false);
  // Apply the write result to every card before another click. Plan and
  // layout revisions are independent, including during a background refresh.
  const acceptAgenda = useCallback((scope: string, agenda: DesktopPlan) => {
    setSnapshot(current => current?.scope === scope && current.agenda && current.agenda.revision < agenda.revision
      ? { ...current, agenda } : current);
  }, []);
  const accept = useCallback((next: Snapshot) => {
    if (!live.current) return;
    version.current++;
    setSnapshot(current => {
      if (current?.scope !== next.scope) return next;
      if (current.revision > next.revision) return current;
      return current.agenda && next.agenda && current.agenda.revision > next.agenda.revision
        ? { ...next, agenda: current.agenda } : next;
    });
    setError("");
  }, []);
  const refresh = useCallback(
    async (reason: ChangeReason = "refresh") => {
      const id = ++version.current;
      if (reason === "scope") {
        setSnapshot(null);
        setError("");
      }
      if (disconnected.current) {
        disconnected.current = false;
        setSubscriptionAttempt((n) => n + 1);
        return;
      }
      try {
        const window = await getWindowState();
        if (!live.current || id !== version.current) return;
        const visible = window.visible && !document.hidden;
        setWindowState({ ...window, visible });
        if (!visible) return;
        const next = await getSnapshot();
        if (live.current && id === version.current) accept(next);
      } catch (cause) {
        if (!live.current || id !== version.current) return;
        if (cause instanceof WorkbenchError && [401, 403, 409].includes(cause.status)) setSnapshot(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [accept],
  );
  useEffect(() => {
    live.current = true;
    let active = true;
    let dispose: (() => void) | undefined;
    const retry = () => {
      if (disconnected.current && !document.hidden) void refresh();
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", retry);
    // Registration publishes initial native visibility, which starts the first snapshot read.
    void onWorkbenchChange((reason) => {
      if (active) void refresh(reason);
    })
      .then((stop) => {
        if (active) dispose = stop;
        else stop();
      })
      .catch((cause) => {
        if (!active) return;
        disconnected.current = true;
        setSnapshot(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
      live.current = false;
      version.current++;
      dispose?.();
      window.removeEventListener("focus", retry);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [refresh, subscriptionAttempt]);
  return { snapshot, accept, acceptAgenda, refresh, windowState, error };
}

/** A page picked in the management window can arrive before its saved snapshot.
 * Keep the requested id until that page is present, without interrupting edits. */
export function useDesktopPageSync(key:string, page:string|undefined, editing:boolean, busy:boolean, select:(id:string)=>void){
  const accept=useRef(select);
  accept.current=select;
  useEffect(()=>{
    if(editing||busy)return;
    const changed=(event:StorageEvent)=>{
      if(event.key===key && event.newValue)accept.current(event.newValue);
    };
    window.addEventListener("storage",changed);
    return ()=>window.removeEventListener("storage",changed);
  },[key,editing,busy]);
  useEffect(()=>{
    if(!editing&&page)localStorage.setItem(key,page);
  },[editing,page,key]);
}
