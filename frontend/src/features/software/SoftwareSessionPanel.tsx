import ManagedBoard from "./ManagedBoard";
import type {MountRules} from "../../api/software";
import {moveLabel} from "./desktopMove";
import {supervisionLabel} from "./SoftwareSupervision";
import type {SoftwareSession, SoftwareRegistration, SoftwareMonitorStatus, SoftwareCapabilityEvidence} from "../../api/software";
import type { RefObject } from "react";
import { Activity, Layers, ArrowUpRight, ChevronDown, CircleStop, History, Info, Maximize2, MessageSquareText, Minimize2, MonitorUp,
  PanelsTopLeft, Play, Plug, Power, ScanSearch, Settings2, ShieldCheck, Trash2, Unplug } from "lucide-react";
import { SoftwareArtwork, SoftwareMark } from "./SoftwareArtwork";
import {softwareAccessHint} from "./softwareAccess";
import {Button} from "../../components/ui";
import {softwareCanRemount, softwareModeLabel, softwareSessionActive, softwareSessionEmbedded, softwareSessionLabel, softwareSessionUnknown, softwareWindowVisibility} from "./softwarePolicy";
interface Props {
 evidence?: SoftwareCapabilityEvidence;
 viewport?: RefObject<HTMLDivElement>;
 focused?: boolean;
 onFocusChange?: () => void;
 registration: SoftwareRegistration; session?: SoftwareSession; sessions: SoftwareSession[]; available: boolean; busy: boolean; uncertain?: boolean;
 onSession: (id: string) => void; onDiscover: () => void; onLaunch: () => void; onEdit: () => void;
 onHistory: () => void; onDelete: () => void; onDetails: () => void; onMode: (mode: "embedded" | "independent" | "focus") => void;
 onCloseWechat?:()=>void;
 onStop: () => void; onResume: () => void; onRelease: () => void; onReview: () => void;
 onReadChat?: () => void;
 onCrop?:()=>void; rules?:MountRules;refresh?:()=>Promise<void>;
 onDesktop?:()=>void;
 onSwitchDesktop?:()=>void;
 fullAccess?:boolean;
 onGrantAccess?:()=>void;
 monitor?: SoftwareMonitorStatus;
 onMonitorChange?: (enabled: boolean) => void;
}

const monitorState: Record<SoftwareMonitorStatus["state"], string> = {
 watching: "监管中",
 waiting_window: "等待新窗口",
 waiting_process: "等待软件重开",
 unavailable: "状态待核实",
};

const notificationState: Record<NonNullable<SoftwareMonitorStatus["notification_state"]>, string> = {
 checking: "正在检查系统通知",
 watching: "系统通知已接入",
 access_required: "系统通知等待 Windows 访问许可",
 unavailable: "系统通知来源暂不可用",
};
const contentState: Record<NonNullable<SoftwareMonitorStatus["content_state"]>, string> = {
 checking: "正在检查窗口内容",
 watching: "正在监控窗口内容和控件状态",
 paused:"AI 会话已停止，请先恢复会话。",
 reconnect_required:"窗口已变化，请重新连接后在登记与许可中切换监管窗口。",
 permission_required: "窗口内容监管需要软件观察许可",
 unavailable: "当前窗口暂无可监控的内容或控件状态",
};
export function SoftwareWindowStage({session, name, busy, onMount, registration, evidence, onEdit, onDetails}: {
 session?: SoftwareSession; name: string; busy: boolean; onMount: () => void;
 registration?: SoftwareRegistration; evidence?: SoftwareCapabilityEvidence; onEdit?: () => void; onDetails?: () => void;
}) {
 if (!session || !softwareSessionActive(session)) return null;
 const {window} = session;
 const away = window.mode==="isolated" || window.mode==="virtual";
 if (away) {
  const receipt = evidence?.session_id===session.id && evidence.generation===session.generation
   ? evidence.entries.find(item=>item.dimension==="background_interaction")?.source : undefined;
  const enabled = registration?.allow_observe && registration.allow_actions;
  const label = !registration?.allow_observe ? "未开启控件观察" : !enabled ? "已允许观察，未授权操作"
   : receipt==="background_control" ? "已核实后台控件操作"
   : receipt==="background_uia" ? "已读到后台控件，操作待验证" : "已授权，等待后台操作验证";
  return <div className="sw-stage-prompt">
   <SoftwareArtwork scene="away"/>
   <strong>{name} · {softwareModeLabel(window.mode)}</strong>
   <p role="status">{label}</p>
   <p>{enabled ? "可让 AI 填写或勾选支持的控件，操作后会回读核对。" : "打开「登记与许可」可设置观察和操作权限。"}
    {registration?.adapter==="wechat" ? "微信发消息和填写草稿需在主桌面进行。" : "可在「桌面位置」查看窗口，或开启后台监管。"}</p>
   {onEdit && onDetails && <Button size="sm" variant="secondary" disabled={busy} onClick={enabled ? onDetails : onEdit}>
    {enabled ? "查看能力验证" : "设置后台许可"}
   </Button>}
  </div>;
 }
 if (softwareSessionEmbedded(session) && window.visible && !window.minimized) {
  return <p className="sw-live-note">调整许可后窗口会自动嵌回。离开页面时恢复独立显示。</p>;
 }
 const hidden = window.minimized || !window.visible;
 return <div className="sw-stage-prompt">
  <SoftwareArtwork scene={hidden ? "hidden" : "independent"}/>
  <strong>{name} · {hidden ? window.minimized ? "已最小化" : "已隐藏" : "正在独立显示"}</strong>
  {softwareCanRemount(session) ? <>
   <p>将窗口放到这里，直接使用软件。</p>
   <Button disabled={busy} onClick={onMount}><MonitorUp size={17} aria-hidden="true"/>嵌回忆涟千言</Button>
  </> : <p>{softwareSessionUnknown(session) ? "请先核对上一次操作的结果。"
   : hidden ? "点击「找回窗口」可在 Windows 中显示原窗口。"
   : window.embedding_supported ? "点击「嵌回忆涟千言」即可继续使用。"
   : "这个窗口只支持独立显示，点击「找回窗口」可切到原窗口。"}</p>}
 </div>;
}

function MonitorControl({monitor,session,available,busy,onMonitorChange}:Props) {
 if (!onMonitorChange || (!monitor && !session)) return null;
 const other = monitor?.session_id && monitor.session_id !== session?.id;
 const active = session && softwareSessionActive(session) && !softwareSessionUnknown(session);
 const state = supervisionLabel(monitor,session);
 return <button type="button" role="switch" aria-label="后台监管" className="sw-monitor-toggle" aria-checked={!!monitor && !other}
   title={other ? "切换到此窗口，停止对原窗口的监管" : "后台监管 · " + state}
   disabled={busy || ((!monitor || !!other) && (!available || !active || session?.state!=="active"))}
   onClick={()=>onMonitorChange(!monitor || !!other)}>
   <span>后台监管 · {state}</span><i aria-hidden="true"/>
 </button>;
}

function MonitorActivity({monitor,session}: Pick<Props,"monitor"|"session">) {
 if (!monitor || (monitor.session_id && monitor.session_id !== session?.id)) return null;
 const current = monitor.content_state ? contentState[monitor.content_state] : monitorState[monitor.state];
 const notification = monitor.notification_state;
 const latest = monitor.latest;
 return <details className="sw-monitor-details">
   <summary>
     <Activity size={15} aria-hidden="true"/>
     <span>{latest?.summary || current}</span>
     {monitor.checked_at ? <time>上次检查 {new Date(monitor.checked_at).toLocaleTimeString()}</time> : null}
     <ChevronDown size={14} aria-hidden="true"/>
   </summary>
   <div>
     {latest && <p>{latest.summary}。{latest.explanation ?? (latest.explaining ? "AI 正在解释…" : "AI 解释暂不可用。")}</p>}
     {latest && <p>{current}</p>}
     {notification && <p>{notificationState[notification]}</p>}
   </div>
 </details>;
}

export default function SoftwareSessionPanel(props: Props) {
 const {registration, session, sessions, available, busy, focused} = props;
 const active = session && softwareSessionActive(session);
 const unknown = session && softwareSessionUnknown(session);
 const embedded = softwareSessionEmbedded(session);
 const permissionHint = available ? softwareAccessHint(registration, session) : "";
 const missingChatText = Boolean(session?.window.minimized && !registration.allow_content);
 const windowStatus = active && (session.window.minimized ? "窗口已最小化"
  : !session.window.visible ? "窗口已隐藏" : session.window.focused ? "窗口已聚焦" : "窗口未聚焦");
 const activeSessions = sessions.filter(softwareSessionActive);
 const picker = activeSessions.length > 1 || (!active && activeSessions.length > 0);
 const separate = active && (session.window.mode === "isolated" || session.window.mode === "virtual");
 const switchLabel=session?moveLabel(session.window):"移到其他桌面";
 const focusLabel = focused ? "退出专注" : "专注窗口";
 const FocusIcon = focused ? Minimize2 : Maximize2;
 const canRecover = active && !separate && (!embedded || session.window.minimized || !session.window.visible);
 const monitor = props.monitor;
 const info = [
   { label:"会话详情", Icon:Info, action:props.onDetails },
   { label:"登记与许可", Icon:Settings2, action:props.onEdit },
   { label:"操作记录", Icon:History, action:props.onHistory },
 ];
 return <>
   <section className="software-session-panel" aria-label="软件会话与操作">
    <div className="software-session-toolbar">
     <div className="software-title-state">
      <SoftwareMark app={registration}/>
      <div className="sw-session-name">
       <h2 title={registration.name}>{registration.name}</h2>
       <div className="software-session-state" role="status" data-state={unknown ? "unknown" : active ? "active":"idle"}>
        <span>{session ? softwareSessionLabel(session.state) : "已登记 · 未连接"}</span>
        {active && <span>{softwareModeLabel(session.window.mode)} · {windowStatus}</span>}
       </div>
      </div>
     </div>
     {picker && <label className="software-session-picker">
      <select aria-label="已关联会话" value={session?.id ?? ""} disabled={busy} onChange={event=>props.onSession(event.target.value)}>
       {!active && <option value={session?.id ?? ""}>选择已连接窗口</option>}
       {activeSessions.map((item,index)=><option key={item.id} value={item.id}>
        窗口 {index+1} · {softwareWindowVisibility(item.window)} · #{item.window.identity.hwnd}
       </option>)}
      </select><ChevronDown size={14} aria-hidden="true"/>
     </label>}
     <div className="software-toolbar-meta">
      <details className="mr-extra" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false}} onKeyDown={e=>{if(e.key==="Escape"){e.currentTarget.open=false;e.currentTarget.querySelector("summary")?.focus()}}}>
     <summary>更多 <ChevronDown size={14}/></summary><div onClick={e=>{if((e.target as Element).closest("button"))e.currentTarget.closest("details")!.open=false}}>
     {info.map(({label,Icon,action})=>
       <Button key={label} variant="ghost" size="sm" aria-label={label} title={label} disabled={busy} onClick={action}>
        <Icon size={16} aria-hidden="true"/><span>{label}</span>
       </Button>)}
      {active&&<Button size="sm" variant="ghost" disabled={busy||!available} onClick={props.onDiscover}><Plug size={16}/>连接其他窗口</Button>}
      </div></details>
      {!active && <Button size="sm" variant="ghost" iconOnly aria-label="移除登记" title="移除登记" className="sw-remove"
       disabled={busy || activeSessions.length>0} onClick={props.onDelete}><Trash2 size={16} aria-hidden="true"/></Button>}
      {props.onFocusChange && <Button size="sm" variant={focused ? "secondary":"ghost"} className="sw-zoom"
       aria-label={focusLabel} aria-pressed={!!focused} title={focusLabel} onClick={props.onFocusChange}>
       <FocusIcon size={16} aria-hidden="true"/><span>{focusLabel}</span>
      </Button>}
     </div>
    </div>
    {active && <div className="software-row-actions">
     {registration.adapter === "wechat" && props.onReadChat && (embedded||!props.refresh) && <Button size="sm" variant="ghost" aria-label="读取当前群聊"
      disabled={busy || !available || session.state !== "active" || !registration.allow_observe || missingChatText}
      title={!registration.allow_observe ? "请先在登记与许可中开启 AI 观察" : missingChatText ? "最小化读取需要正文许可" : "读取当前群聊"} onClick={props.onReadChat}>
       <MessageSquareText size={16} aria-hidden="true"/><span>读取当前群聊</span>
     </Button>}
     {props.onSwitchDesktop && <Button size="sm" variant="secondary" className="sw-desktop-action" disabled={busy || !available || session.state!=="active"} aria-label={switchLabel} title={switchLabel} onClick={props.onSwitchDesktop}>
      <Layers size={15}/><span>{switchLabel==="移到其他桌面"?"送到后台":switchLabel==="移回主桌面"?"带回来":switchLabel}</span>
     </Button>}
     {props.onDesktop && <Button size="sm" variant="ghost" aria-label="桌面位置" title="桌面位置" disabled={busy || !available || unknown}
       onClick={props.onDesktop}><PanelsTopLeft size={16} aria-hidden="true"/><span>桌面位置</span></Button>}
     {!separate && <>
      {!embedded && (!available || !softwareCanRemount(session)) && <Button size="sm" variant="ghost" title="嵌回忆涟千言" aria-label="嵌回忆涟千言"
       disabled={busy || !available || !session.window.embedding_supported || unknown} onClick={()=>props.onMode("embedded")}>
       <MonitorUp size={16} aria-hidden="true"/><span>嵌回忆涟千言</span>
      </Button>}
      <Button size="sm" variant="ghost" disabled={busy || !available} title={canRecover ? "找回窗口":"独立显示"}
       aria-label={canRecover ? "找回窗口":"独立显示"} onClick={()=>props.onMode("focus")}>
       {canRecover ? <ScanSearch size={16}/> : <ArrowUpRight size={16}/>}<span>{canRecover ? "找回窗口":"独立显示"}</span>
      </Button>
      {embedded && canRecover && <Button size="sm" variant="ghost" aria-label="解除嵌入" title="解除嵌入"
       disabled={busy || !available} onClick={()=>props.onMode("independent")}><Unplug size={16}/><span>解除嵌入</span></Button>}
     </>}
     {props.onCloseWechat && registration.adapter==="wechat" && !separate && session.window.visible && <Button size="sm" variant="ghost" disabled={busy||!available||unknown} aria-label="关闭微信窗口" title="关闭微信窗口" onClick={props.onCloseWechat}>
       <Power size={16}/><span>关闭窗口</span></Button>}
     <div className="sw-control-group">
      {session.state === "stopped" ?
       <Button size="sm" variant="ghost" disabled={busy || !available} aria-label="恢复 AI 会话" title="恢复 AI 会话" onClick={props.onResume}><Play size={16}/><span>恢复 AI 会话</span></Button> :
       <Button size="sm" variant="ghost" disabled={busy} aria-label="停止 AI 操作" title="停止 AI 操作" onClick={props.onStop}><CircleStop size={16}/><span>停止 AI 操作</span></Button>}
      <Button size="sm" variant="ghost" disabled={busy} title="断开会话…" aria-label="断开会话…" onClick={props.onRelease}>
       <Power size={16}/><span>断开会话…</span>
      </Button>
     </div>
    </div>}
   </section>
   {active && session.window.reason && <p className="software-notice">{session.window.reason}</p>}
   {session?.last_error && <p role="status" className="software-error">{session.last_error}</p>}
   {unknown && <div className="software-unknown"><p>有操作结果尚未确定。请检查原窗口和操作记录，系统不会自动重复原动作。</p>
     <Button size="sm" variant="secondary" disabled={busy} onClick={props.onReview}>核对未知结果…</Button></div>}
   <div className="sw-stage">
    <div ref={props.viewport} className="software-viewport" aria-label="软件原生显示区域"
      data-native-mode={active ? session.window.mode : "none"}>
     {available && active && props.refresh && !embedded ? <ManagedBoard key={[session.id,session.generation,registration.revision,session.window.mode,session.state,session.window.visible,session.window.minimized].join("-")}
       app={registration} s={session} read={props.onReadChat} crop={props.onCrop} evidence={props.evidence} monitor={monitor}
       rules={props.rules} refresh={props.refresh} move={props.onSwitchDesktop} recover={()=>props.onMode("focus")} edit={props.onEdit}
       embed={()=>props.onMode("embedded")} busy={busy}/> : available && active && <SoftwareWindowStage session={session} name={registration.name} busy={busy} onMount={()=>props.onMode("embedded")}
       registration={registration} evidence={props.evidence} onEdit={props.onEdit} onDetails={props.onDetails}/>}
    </div>
    {!active && <div className="sw-stage-prompt">
     <SoftwareArtwork scene={session ? "lost" : "connect"}/>
     <strong>{session ? "重新连接窗口" : "准备连接"}</strong>
     <p>{session ? "上一次连接已结束，请重新选择正在运行的窗口。" : "连接已打开的窗口，或启动一个新实例。"}</p>
     <div className="sw-connect-actions">
      <Button disabled={busy || !available} onClick={props.onDiscover}><Plug size={16}/>{session ? "重新连接软件" : "连接软件"}</Button>
      <Button variant="secondary" disabled={busy || !available || props.uncertain} onClick={props.onLaunch}><Play size={15}/>启动程序…</Button>
     </div>
    </div>}
   </div>
   <footer className="sw-session-footer">
    <div className="sw-permission-line">
     <div className="sw-access" role="group" aria-label="当前 AI 许可">
      <div className="software-permission-summary">
       <ShieldCheck size={16} aria-hidden="true"/>
       <span>控件观察{registration.allow_observe ? "已允许" : "关闭"}</span>
       <span>正文读取{registration.allow_content ? "已允许" : "关闭"}</span>
       <span>文字识别{registration.allow_window_ocr ? "已允许" : "关闭"}</span>
       <span>AI 操作{registration.allow_actions ? props.fullAccess ? "已允许" : "可请求审批" : "关闭"}</span>
       {props.onGrantAccess && (props.fullAccess
          ? !registration.allow_actions || !registration.allow_content || !registration.allow_observe
          : registration.adapter==="wechat" && (!registration.allow_observe || !registration.allow_content)) &&
        <button type="button" className="sw-grant-access" disabled={busy || !available || unknown}
          title={props.fullAccess ? "对当前软件开启控件观察、可见文字和操作。保留整窗识别设置，微信发信仍要确认。" : "只开启控件观察与微信正文读取，保留其他许可。"}
          onClick={props.onGrantAccess}>{props.fullAccess?"允许 AI 读取和操作":"允许 AI 读取微信正文"}</button>}
      </div>
      {permissionHint && <div className="sw-access-hint">
       <span>{permissionHint}</span>
       {session?.state === "active" && <button type="button" disabled={busy} onClick={props.onEdit}>查看许可</button>}
      </div>}
     </div>
     <MonitorControl {...props}/>
    </div>
    <MonitorActivity monitor={monitor} session={session}/>
   </footer>
 </>;
}
