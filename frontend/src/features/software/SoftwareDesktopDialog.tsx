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
  onClose: () => void;
  onMove: (desktop: string) => void;
  onVisit: () => void;
  onPreview: (enabled: boolean) => void;
}

export default function SoftwareDesktopDialog({returnFocusRef, session, registration, pinned, busy, error, onClose, onMove, onVisit, onPreview}: Props) {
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
  }, [session.id, session.generation, revision]);
  const selected = pinned === session.id;
  const canPreview = registration.allow_observe && session.window.visible && !session.window.minimized && session.state === "active";
  return <Modal open returnFocusRef={returnFocusRef} title="桌面位置" layout="editor" size="lg" className="software-dialog software-location-dialog" onClose={() => !busy && onClose()}
    footer={<>
      {error && <p role="alert" className="software-error">{error}</p>}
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
          <p>窗口在另一个 Windows 桌面中。进入后，点顶部「返回主桌面」即可回来。已有窗口无法在隔离桌面和任务视图之间移动。</p>
          <Button disabled={busy} onClick={onVisit}><ArrowUpRight size={16} aria-hidden="true"/>进入隔离桌面</Button>
        </section> : <section>
          <h3 className="sd-section-label"><Monitor size={17} aria-hidden="true"/>Windows 任务视图</h3>
          <div className="sd-destinations">
            {desktops.choices.map((desktop, index) => <div key={desktop.id} className="software-desktop-row" data-selected={desktop.selected || undefined}>
              <span title={desktop.id}>
                {desktop.host ? "主桌面" : "其他桌面 " + (index + (desktops.choices[0]?.host ? 0 : 1))}
                {desktop.host && <small>忆涟千言所在桌面</small>}
              </span>
              {desktop.selected ? <strong><Check size={15} aria-hidden="true"/>窗口在这里</strong> :
                <Button variant="secondary" size="sm" disabled={busy || session.state !== "active"} onClick={() => onMove(desktop.id)}>
                  {desktop.host ? "移回主桌面" : "移到这里"}
                </Button>}
            </div>)}
          </div>
          <p>{desktops.reason || "只列出有窗口的桌面。按 Win + Tab 新建桌面，打开一个窗口后点「重新读取」。部分软件需要在任务视图中手动移动。"}</p>
        </section>}
      <section>
        <h3 className="sd-section-label"><PanelsTopLeft size={17} aria-hidden="true"/>Windows 桌面预览</h3>
        <p>将窗口画面固定在壁纸上，可拖动、调整大小或暂停。预览仅供本机查看，请回到原窗口操作软件。断开后自动移除。</p>
        {!selected && !canPreview && <p className="sd-status" role="status">{!registration.allow_observe ? "请先在「登记与许可」中允许观察软件窗口。" : "请先恢复会话并显示窗口。"}</p>}
        <Button variant="secondary" disabled={busy || (!selected && !canPreview)} onClick={() => onPreview(!selected)}>
          {selected ? <PinOff size={15} aria-hidden="true"/> : <Pin size={15} aria-hidden="true"/>}
          {selected ? "移除桌面预览" : pinned ? "替换当前桌面预览" : "固定到桌面"}
        </Button>
      </section>
    </div>
  </Modal>;
}
