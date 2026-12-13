import { ArrowUpRight, EyeOff, X } from "lucide-react";

interface Props {
  busy: boolean;
  editing: boolean;
  onMain: () => void;
  onPeek: () => void;
  onClose: () => void;
}

export default function WorkbenchWindowActions({ busy, editing, onMain, onPeek, onClose }: Props) {
  return <>
    <button type="button" role="menuitem" aria-label="打开主窗口" title="打开主窗口" className="dw-icon" disabled={busy} onClick={onMain}>
      <ArrowUpRight size={17} />
    </button>
    <button type="button" role="menuitem" aria-label="隐藏卡片看壁纸" title="隐藏卡片看壁纸，可从系统托盘恢复" className="dw-icon"
      disabled={busy || editing} onClick={onPeek}>
      <EyeOff size={17} />
    </button>
    <button type="button" role="menuitem" aria-label="关闭桌面工作台" title="关闭桌面工作台" className="dw-icon" disabled={busy} onClick={onClose}>
      <X size={17} />
    </button>
  </>;
}
