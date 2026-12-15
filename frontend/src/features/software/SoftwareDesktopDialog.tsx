import { useEffect, useState } from "react";
import { AppWindow, ArrowUpRight, Check, Layers, Monitor, PanelsTopLeft, Pin, PinOff, RotateCw } from "lucide-react";
import "./softwareDialogs.css";
import { Button, Modal } from "../../components/ui";
import { getSoftwareDesktops, type SoftwareDesktops, type SoftwareRegistration, type SoftwareSession } from "../../api/software";
import { softwareError } from "./softwareForm";

interface Props {
  returnFocusRef?: React.RefObject<HTMLElement>;
  session: SoftwareSession;
  registration: SoftwareRegistration;
  pinned?: string | null;
  busy: boolean;
  error: string;
  manualTarget?: string;
  onConfirmed?: (id:string) => void;
  onReconnect: () => void;
  onRestore: () => void;
  onClose: () => void;
  onMove: (desktop: string) => void;
  onVisit: () => void;
  onPreview: (enabled: boolean) => void;
}

export default function SoftwareDesktopDialog({returnFocusRef, session, registration, pinned, busy, error, manualTarget, onConfirmed, onReconnect, onRestore, onClose, onMove, onVisit, onPreview}: Props) {
  const [desktops, setDesktops] = useState<SoftwareDesktops>();
  const [loadError, setLoadError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoadError("");
    setDesktops(undefined);
    void getSoftwareDesktops(session).then(data => {
      if (active) setDesktops(data);
    }).catch(cause => { if (active) setLoadError(softwareError(cause)); });
    return () => { active = false; };
  }, [session.id, session.generation, session.window.mode, session.window.visible, session.window.minimized, session.state, manualTarget, error, revision]);
  // When returning from Task View, re-read positions. After a refused move, confirm
  // both the session mode and the exact desktop ID; never reissue the move.
  useEffect(() => {
    if (busy) return;
    const read = () => refresh(n=>n+1);
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [manualTarget,busy]);
  useEffect(() => {
    if (!manualTarget || busy || session.state!=="active") return;
    const target=desktops?.choices.find(item=>item.id===manualTarget && item.selected);
    if (target && session.window.mode===(target.host?"independent":"virtual")) onConfirmed?.(target.id);
  }, [desktops,manualTarget,busy,session,onConfirmed]);
  const hidden=!session.window.visible || session.window.minimized;
  const stopped=session.state==="stopped";
  const active=session.state==="active";
  const destinations=desktops?.choices??[];
  const hasOther=destinations.some(d=>!d.host);
  const selected = pinned === session.id;
  const canPreview = registration.allow_observe && session.window.visible && !session.window.minimized && session.state === "active";
  return <Modal open returnFocusRef={returnFocusRef} title="桌面位置" layout="editor" size="lg" className="software-dialog software-location-dialog" onClose={() => !busy && onClose()}
    footer={<>
      {error && <p role="alert" className="software-error">{manualTarget
        ? "Windows 未允许直接移动。按 Win + Tab，拖动「"+registration.name+"」到标注的目标桌面。回到这里会自动核对。"
        : error}</p>}
      <Button variant="secondary" disabled={busy} onClick={onClose}>完成</Button>
    </>}>
    <div className="software-desktop-content">
      <div className="sd-app-row">
        <span className="sd-app-mark"><AppWindow size={18} aria-hidden="true"/></span>
        <strong>{registration.name}</strong>
        <Button variant="secondary" size="sm" disabled={busy} onClick={()=>refresh(n=>n+1)}><RotateCw size={15} aria-hidden="true"/>重新读取</Button>
      </div>
      {loadError ? <p role="alert" className="software-error">{loadError}</p>
        : !desktops ? <p className="sd-loading" role="status">正在核对窗口位置…</p>
        : desktops.isolated ? <section>
          <h3 className="sd-section-label"><Layers size={17} aria-hidden="true"/>隔离桌面</h3>
          <p>进入后可点击顶部「返回主桌面」。顶部显示快捷键时，也可以按 Ctrl + Alt + Home 返回。程序仍在隔离桌面运行。</p>
          <Button disabled={busy} onClick={onVisit}><ArrowUpRight size={16} aria-hidden="true"/>进入隔离桌面</Button>
        </section> : <section>
          <h3 className="sd-section-label"><Monitor size={17} aria-hidden="true"/>移动到 Windows 桌面</h3>
          {!active ? <p role="status">{stopped?"会话已停止，请先恢复会话。":"请重新选择已打开的软件主窗口。"}</p>
            : desktops.reason ? <p className="sd-location-hint" role="status">{desktops.reason}</p>
            : hidden ? <p role="status">窗口已最小化或隐藏。移动时将自动恢复。</p>
            : <p>移动当前窗口，电脑仍停留在这个桌面。</p>}
          {busy && <p role="status">正在核对窗口和目标桌面…</p>}
          <div className="sd-destinations">
            {destinations.map((desktop,index)=><div key={desktop.id} className="software-desktop-row" data-selected={desktop.selected || undefined}>
              <span><b>{desktop.host?"主桌面":"虚拟桌面 "+index}</b>
                <small>{desktop.host?"忆涟千言所在桌面":manualTarget===desktop.id?"上次选择的目标":"Windows 任务视图"}</small>
              </span>
              {desktop.selected?<strong><Check size={15} aria-hidden="true"/>窗口在这里</strong>:
                <Button size="sm" variant={desktop.host && !destinations.some(d=>d.selected)?"secondary":"primary"}
                  disabled={busy || !active} onClick={()=>onMove(desktop.id)}>
                  {desktop.host?"移回主桌面":hidden?"恢复并移入":"移到这里"}
                </Button>}
            </div>)}
          </div>
          {active && destinations.length>0 && !hasOther && <>
            <p>当前只有主桌面。创建后会把此窗口移入新桌面。</p>
            <Button disabled={busy} onClick={()=>onMove("new")}>新建虚拟桌面并移入</Button>
          </>}
          {active && !destinations.length && <p>可按 Win + Tab 查看或新建桌面，返回后会自动重新读取。</p>}
        </section>}
      {!desktops?.isolated && <div className="sd-recovery">
        {(stopped || (active && hidden && session.window.mode!=="virtual")) && <Button variant="secondary" size="sm" disabled={busy} onClick={onRestore}>{stopped?"恢复会话":"仅显示窗口"}</Button>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={onReconnect}>重新选择窗口</Button>
      </div>}
      <details className="sd-preview-options">
        <summary><PanelsTopLeft size={17} aria-hidden="true"/>桌面预览{selected?" · 已固定":""}</summary>
        <p>将窗口画面固定在壁纸上，可拖动、调整大小或暂停。预览仅供本机查看，请回到原窗口操作软件。断开后自动移除。</p>
        {!selected && !canPreview && <p className="sd-status" role="status">{!registration.allow_observe ? "请先在「登记与许可」中允许观察软件窗口。" : !active?"请先恢复会话。":"请先显示窗口，再开启预览。"}</p>}
        <Button variant="secondary" disabled={busy || (!selected && !canPreview)} onClick={() => onPreview(!selected)}>
          {selected ? <PinOff size={15} aria-hidden="true"/> : <Pin size={15} aria-hidden="true"/>}
          {selected ? "移除桌面预览" : pinned ? "替换当前桌面预览" : "固定到桌面"}
        </Button>
      </details>
    </div>
  </Modal>;
}
