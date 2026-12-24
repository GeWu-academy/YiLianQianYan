import { lazy, Suspense, useEffect, useState } from "react";
import { useProductPreferences } from "../system/useProductPreferences";
import type { Scope } from "./commandModel";
export { getPaletteResults, getRecentCommandIds, saveRecentCommandId } from "./commandModel";

const CommandPanel = lazy(() => import("./CommandPanel"));
const OPEN_EVENT = "yilian:open-command-palette";

interface Opening { scope: Scope; query: string }
export function openCommandPalette(scope: Scope = "all", query = "") {
  window.dispatchEvent(new CustomEvent<Opening>(OPEN_EVENT, {detail: {scope,query}}));
}

export default function CommandPalette({onNavigate}: {onNavigate?: (route: string) => void} = {}) {
  const {preferences, loaded, error} = useProductPreferences();
  const [scope, setScope] = useState<Opening | null>(null);
  useEffect(() => {
    const otherDialog = () => Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
      .some(node=>!node.closest('[aria-hidden="true"], [inert], [hidden]'));
    function show(event: Event) {
      if (!otherDialog()) setScope((event as CustomEvent<Opening>).detail ?? {scope:"all",query:""});
    }
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      if (!scope && otherDialog()) return;
      event.preventDefault();
      if (!event.repeat) setScope(scope ? null : {scope:"all",query:""});
    }
    const reset = () => setScope(null);
    window.addEventListener(OPEN_EVENT, show);
    window.addEventListener("keydown", shortcut);
    window.addEventListener("yilian:profile-transition",reset);
    return () => {
      window.removeEventListener(OPEN_EVENT, show);
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("yilian:profile-transition",reset);
    };
  },[scope]);
  return scope ? <Suspense fallback={null}>
    <CommandPanel initialScope={scope.scope} initialQuery={scope.query} preferences={preferences} ready={loaded} preferencesFailed={!!error && !loaded} onNavigate={onNavigate} close={()=>setScope(null)}/>
  </Suspense> : null;
}
