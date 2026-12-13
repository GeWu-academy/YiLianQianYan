import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function useWorkbenchCloseRequest(onRequest: () => void, onError: (message: string) => void) {
  const current = useRef(onRequest);
  current.current = onRequest;
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested(event => {
      if (!active) return;
      event.preventDefault();
      current.current();
    }).then(stop => {
      if (active) unsubscribe = stop;
      else stop();
    }).catch(cause => {
      if (active) onError(String(cause));
    });
    return () => { active = false; unsubscribe?.(); };
  }, [onError]);
}
