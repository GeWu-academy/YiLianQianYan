import { useEffect, useRef, useState } from "react";
import type { Entry } from "./desktopWorkbenchApi";
import { acquireArtwork } from "./shortcutArtworkCache";
import "./shortcutOptions.css";

function IconPreview({ scope, entry }: { scope: string; entry: Entry }) {
  const root = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    const node = root.current;
    if (!node || !window.__TAURI_INTERNALS__) return;
    let active = true;
    let release: (() => void) | undefined;
    const observer = new IntersectionObserver(([item]) => {
      if (!item.isIntersecting || !active) return;
      observer.disconnect();
      const resource = acquireArtwork(scope, null, entry.id);
      release = resource.release;
      void resource.result.then(image => { if (active) setUrl(image.url); }, () => {});
    }, { root: node.closest(".dw-shortcut-list") });
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
      release?.();
    };
  }, [entry.id, scope]);
  return <span className="dw-option-art" ref={root} aria-hidden="true">
    {url ? <img src={url} draggable={false} alt="" onError={()=>setUrl("")}/> : entry.title.slice(0, 1)}
  </span>;
}

export default function ShortcutOptions({ scope, entries, selected, already, capacity, onChange }: {
  scope: string;
  entries: Entry[];
  selected: string[];
  already?: Set<string | null | undefined>;
  capacity?: number;
  onChange: (ids: string[]) => void;
}) {
  const checked = new Set(selected);
  return <div className="dw-shortcut-list dw-option-list">
    {entries.map(entry => {
      const added = already?.has(entry.id);
      const limited = capacity !== undefined && selected.length >= capacity;
      const active = checked.has(entry.id);
      return <label key={entry.id} title={entry.title}>
        <IconPreview scope={scope} entry={entry}/>
        <span className="dw-option-caption">
          <span>{entry.title}</span>
          <small>{added ? "已添加" : entry.status}</small>
        </span>
        <input type="checkbox" checked={active} disabled={added || (!active && limited)}
          onChange={event=>onChange(event.target.checked ? [...selected,entry.id] : selected.filter(id=>id!==entry.id))}/>
      </label>;
    })}
  </div>;
}
