import { useEffect } from "react";
import { Check, Plus, Redo2, Undo2 } from "lucide-react";
import { Button } from "../../components/ui";
import { AppearancePicker, type Appearance } from "./WorkbenchAppearance";
import type { HistoryDirection } from "./workbenchDraft";
import "./workbenchControls.css";

interface Props {
  backgroundPage?: string;
  appearance: Appearance;
  onAppearance: (value: Appearance) => void;
  onAdd: (point: {x:number; y:number}) => void;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  overlayOpen: boolean;
  saveDisabled: boolean;
  onStep: (direction: HistoryDirection) => void;
  onCancel: () => void;
  onDone: () => void;
}

export default function WorkbenchEditBar({ backgroundPage, appearance, onAppearance, onAdd, canUndo, canRedo, busy, overlayOpen, saveDisabled, onStep, onCancel, onDone }: Props) {
  useEffect(() => {
    if (busy || overlayOpen) return;
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input, textarea, select"))) return;
      if (document.querySelector('.dw-workbench[data-card-moving="true"], .dw-card[data-dragging="true"]')) {
        if (["z","y"].includes(event.key.toLowerCase())) event.preventDefault();
        return;
      }
      const key = event.key.toLowerCase();
      const direction = key === "z" ? (event.shiftKey ? "redo" : "undo") : key === "y" ? "redo" : null;
      if (!direction) return;
      event.preventDefault();
      if (!event.repeat && (direction === "undo" ? canUndo : canRedo)) onStep(direction);
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [busy, overlayOpen, canUndo, canRedo, onStep]);

  return <div className="dw-finish dw-edit-bar" data-desktop-region="" role="group" aria-label="桌面编辑">
    <span className="dw-mode-label" title="按鼠标中键保存并返回精简模式">编辑模式</span>
    <div className="dw-edit-cluster">
      <Button size="sm" variant="ghost" className="dw-edit-add" aria-label="添加组件" title="添加组件" disabled={busy} loadingLabel=""
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          onAdd({x:rect.left, y:rect.bottom});
        }}><Plus size={16} aria-hidden="true"/><span className="dw-edit-add-text">添加组件</span></Button>
      <AppearancePicker value={appearance} onChange={onAppearance} disabled={busy} backgroundPage={backgroundPage}/>
    </div>
    <div className="dw-edit-cluster dw-history-actions">
      <button type="button" className="dw-icon" aria-label="撤销" title="撤销（Ctrl+Z）" aria-keyshortcuts="Control+z"
        disabled={busy || !canUndo} onClick={() => onStep("undo")}><Undo2 size={16} aria-hidden="true"/></button>
      <button type="button" className="dw-icon" aria-label="重做" title="重做（Ctrl+Shift+Z）" aria-keyshortcuts="Control+Shift+z Control+y"
        disabled={busy || !canRedo} onClick={() => onStep("redo")}><Redo2 size={16} aria-hidden="true"/></button>
    </div>
    <div className="dw-edit-cluster">
      <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel} loadingLabel="">取消</Button>
      <Button size="sm" className="dw-edit-done" title="保存并返回精简模式" disabled={busy || saveDisabled} onClick={onDone} loadingLabel="">
        <Check size={15} aria-hidden="true"/>完成
      </Button>
    </div>
  </div>;
}
