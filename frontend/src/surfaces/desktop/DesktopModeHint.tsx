import { useLayoutEffect, useRef, useState } from "react";
import { Check, Layers } from "lucide-react";
import type { DesktopPage } from "./desktopWorkbenchApi";

// Announce a change briefly, keeping the normal desktop free of navigation chrome.
export default function DesktopModeHint({ editing, page, pages, notice }: {
  editing: boolean; page?: DesktopPage; pages: DesktopPage[]; notice: string;
}) {
  const previous = useRef({ editing, id: page?.id });
  const [hint, setHint] = useState<"simple" | "page">();
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { editing, id: page?.id };
    if (editing || !page) { setHint(undefined); return; }
    if (!last.editing && last.id === page.id) return;
    setHint(last.editing ? "simple" : "page");
    const timer = window.setTimeout(() => setHint(undefined), last.editing && notice ? 2600 : 1050);
    return () => window.clearTimeout(timer);
  }, [editing, page?.id]);
  if (editing) return null;
  if (notice && hint !== "simple") return <div className="dw-status" data-desktop-region="" role="status">{notice}</div>;
  if (!hint || !page) return null;
  const Icon = hint === "simple" ? Check : Layers;
  return <div className="dw-mode-hint" data-desktop-region="" role="status">
    <Icon size={15} aria-hidden="true"/>
    <span>{hint === "simple" ? "桌面模式" : page.name}</span>
    {hint === "simple" && notice && <small>{notice}</small>}
    {hint === "page" && <small>{pages.indexOf(page) + 1} / {pages.length}</small>}
  </div>;
}
