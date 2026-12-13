import { useEffect, useRef, useState } from "react";
import { isConflict } from "./desktopWorkbenchApi";

export function useWorkbenchCommand(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const alive = useRef(true);
  const operation = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  async function action(fn: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (cause) {
      if (alive.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
        if (isConflict(cause)) await refresh();
      }
    } finally {
      operation.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return { busy, setBusy, notice, setNotice, error, setError, alive, operation, action };
}
