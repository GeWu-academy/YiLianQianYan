import { useEffect, useRef, useState } from "react";
import { listDesktopShortcuts, type Snapshot } from "./desktopWorkbenchApi";

export function useDesktopShortcuts(visible: boolean) {
  const [shortcuts, setShortcuts] = useState<Snapshot["catalog"]["shortcuts"]>();
  const [shortcutError, setShortcutError] = useState("");
  const shortcutRequest = useRef(0);
  function loadShortcuts() {
    const version = ++shortcutRequest.current;
    setShortcutError("");
    void listDesktopShortcuts().then((items) => {
      if (version === shortcutRequest.current) setShortcuts(previous =>
        previous?.length === items.length && items.every((item, i) =>
          item.id === previous[i].id && item.title === previous[i].title && item.status === previous[i].status && JSON.stringify(item.playtime)===JSON.stringify(previous[i].playtime))
          ? previous : items);
    }).catch((cause) => {
      if (version === shortcutRequest.current) setShortcutError(String(cause));
    });
  }
  useEffect(() => {
    if (!visible || !navigator.userAgent.includes("Windows")) return;
    loadShortcuts();
    // Native context menus give the WebView focus. Keep directory scans off
    // the first frame and coalesce repeated focus changes.
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(loadShortcuts, 200);
    };
    window.addEventListener("focus", refresh);
    return () => {
      shortcutRequest.current++;
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [visible]);
  return { shortcuts, shortcutError, loadShortcuts };
}
