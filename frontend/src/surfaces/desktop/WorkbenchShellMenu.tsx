import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronRight, Ellipsis } from "lucide-react";
import type { Point } from "./WorkbenchMenu";

interface ShellEntry {
  index: number;
  label: string;
  checked: boolean;
  enabled: boolean;
  submenu: boolean;
}

interface ShellMenu {
  session: string;
  items: ShellEntry[];
}

const release = (session: string) => {
  void invoke("desktop_shell_menu_close", { session }).catch(() => {});
};

// Explorer's command indices belong to this right click only. The root menu
// owns the lease, so moving between sibling flyouts doesn't rebuild the menu.
export function useShellMenu(point: Point | undefined) {
  const [loaded, setLoaded] = useState<{ point: Point; entries: ShellEntry[] }>();
  const session = useRef<string>();
  useEffect(() => {
    if (!point) return;
    let open = true;
    queueMicrotask(() => {
      if (!open) return;
      void invoke<ShellMenu>("desktop_shell_menu_open", { x: point.x, y: point.y }).then(menu => {
        if (!open) { release(menu.session); return; }
        session.current = menu.session;
        setLoaded({ point, entries: menu.items });
      }).catch(() => { if (open) setLoaded({ point, entries: [] }); });
    });
    return () => {
      open = false;
      if (session.current) release(session.current);
      session.current = undefined;
    };
  }, [point]);
  return { entries: loaded?.point === point ? loaded?.entries : undefined, session };
}

// Win32 expects a screen-space exclusion zone. Pass the visible parent panels
// in client coordinates so the host can apply its own monitor DPI.
function submenuAnchor(button: HTMLElement) {
  const row = button.getBoundingClientRect();
  const panels = Array.from(button.closest(".dw-workbench")!.querySelectorAll<HTMLElement>(
    ".dw-context[role=menu]:not([aria-hidden=true])"
  ), el=>el.getBoundingClientRect());
  const start = Math.floor(Math.min(...panels.map(p=>p.left)));
  const end = Math.ceil(Math.max(...panels.map(p=>p.right)));
  const top = Math.floor(Math.min(...panels.map(p=>p.top)));
  const bottom = Math.ceil(Math.max(...panels.map(p=>p.bottom)));
  const panel = button.closest(".dw-menu-child")!.getBoundingClientRect();
  const opensLeft = Math.abs(panel.left-start) < 1 && panels.length > 1;
  const left = opensLeft ? start >= 180 || start > innerWidth-end : innerWidth-end < 180 && start > innerWidth-end;
  return {x:left ? start-1 : end+1, y:Math.round(row.top), parents:[start,top,end,bottom], left};
}

export default function WorkbenchShellMenu({ point, shell, onClose, onError, onLayout, onPopup }: {
  point: Point;
  shell: ReturnType<typeof useShellMenu>;
  onClose: () => void;
  onError: (message: string) => void;
  onLayout: () => void;
  onPopup: (active:boolean) => void;
}) {
  const { entries, session } = shell;
  const choosing = useRef(false);
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    onLayout();
    if (entries && document.activeElement === section.current?.closest('[role="menu"]')) {
      section.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    }
  }, [entries, onLayout]);

  async function choose(entry?: ShellEntry, button?: HTMLElement) {
    if (choosing.current || (entry && (!entry.enabled || !session.current))) return;
    choosing.current = true;
    const token = session.current;
    if (entry?.submenu && token && button) {
      onPopup(true);
      button.setAttribute("aria-expanded","true");
      try {
        const closed = await invoke<boolean>("desktop_shell_menu_select", {
          session:token, index:entry.index, ...submenuAnchor(button),
        });
        if (!button.isConnected || session.current !== token) return;
        if (closed) {
          session.current = undefined;
          onClose();
        } else {
          button.focus({preventScroll:true});
        }
      } catch (cause) {
        if (button.isConnected) {
          onClose();
          onError(`Windows 桌面操作未完成。 ${String(cause)}`);
        }
      } finally {
        button.setAttribute("aria-expanded","false");
        choosing.current = false;
        onPopup(false);
      }
      return;
    }
    let operation: Promise<unknown>;
    if (entry && token) {
      session.current = undefined;
      operation = invoke("desktop_shell_menu_select", {
        session: token, index: entry.index, x: point.x, y: point.y,
      });
    } else {
      operation = invoke("desktop_shell_menu_native", { x: point.x, y: point.y });
    }
    onClose();
    void operation.catch(cause => onError(`Windows 桌面操作未完成。 ${String(cause)}`));
  }

  return <section ref={section} className="dw-shell-section" role="group" aria-label="Windows 桌面">
    <div className="dw-shell-items">
      {entries?.map(entry => <button key={entry.index} type="button"
        role={entry.checked ? "menuitemcheckbox" : "menuitem"} aria-checked={entry.checked || undefined}
        aria-haspopup={entry.submenu ? "menu" : undefined} disabled={!entry.enabled}
        title={entry.label} onClick={event => void choose(entry, event.currentTarget)}
        onKeyDown={event => {
          if (entry.submenu && event.key === "ArrowRight") {
            event.preventDefault();
            event.stopPropagation();
            void choose(entry, event.currentTarget);
          }
        }}>
        <span className="dw-command-mark">{entry.checked && <Check size={14} aria-hidden="true" />}</span>
        <span className="dw-command-label">{entry.label}</span>
        {entry.submenu && <ChevronRight size={13} aria-hidden="true" />}
      </button>)}
      {entries === undefined && <p role="status">正在读取系统菜单…</p>}
      {entries?.length === 0 && <p>请打开完整系统菜单查看此桌面的命令。</p>}
    </div>
    <button type="button" role="menuitem" className="dw-native-menu" onClick={() => void choose()}>
      <Ellipsis size={15} aria-hidden="true" />完整系统菜单
    </button>
  </section>;
}
