import {Activity} from "lucide-react";
import type {SoftwareMonitorStatus, SoftwareRegistration, SoftwareSession} from "../../api/software";
import {Button} from "../../components/ui";

interface Props {
  session?:SoftwareSession;
  registration:SoftwareRegistration;
  monitor?:SoftwareMonitorStatus;
  busy:boolean;
  change:(enabled:boolean)=>void;
  edit?:()=>void;
  reconnect?:()=>void;
}

export function supervisionLabel(monitor:SoftwareMonitorStatus|undefined,session?:SoftwareSession) {
  if(!monitor)return "关闭";
  if(monitor.session_id && monitor.session_id!==session?.id)return "其他窗口";
  if(monitor.state==="waiting_process")return "等待启动";
  if(monitor.state==="waiting_window")return "等待窗口";
  if(monitor.content_state==="reconnect_required")return "需要重连";
  if(session?.state==="stopped" || monitor.content_state==="paused")return "已暂停";
  if(monitor.state==="unavailable")return "待核实";
  if(monitor.content_state==="watching")return monitor.reading_chat?"会话读取中":"控件监管中";
  if(monitor.content_state==="checking")return "检查中";
  return "仅运行状态";
}

export default function SoftwareSupervision({session,registration,monitor,busy,change,edit,reconnect}:Props){
  const other=!!monitor?.session_id && monitor.session_id!==session?.id;
  const enabled=!!monitor && !other;
  const label=supervisionLabel(monitor,session);
  const ready=session?.state==="active";
  const stale=enabled && monitor?.content_state==="reconnect_required";
  const wechat=registration.adapter==="wechat";
  const permission=!registration.allow_observe || (wechat&&!registration.allow_content);
  const note=other?"另一个窗口正在监管。切换后将停止对原窗口的监管。"
    :stale?"窗口已重建。请重新连接并选择新窗口，AI 不会沿用原窗口的操作许可。"
    :!ready?session?.state==="stopped"?"会话已暂停，请回到挂载页恢复会话。":"先连接要监管的软件窗口。"
    :permission?wechat?"如需读取当前微信会话，请勾选「观察」和「读取可见控件文字」并保存。":"如需监管窗口内容，请开启控件观察并保存。"
    :!enabled?"开启后持续检查此窗口的变化，可能交给 AI 解释。此开关立即生效，关闭程序后停止。"
    :monitor?.reading_chat?"已读到当前微信会话，正在检查新消息。发送消息仍需单独确认。"
    :monitor?.content_state==="watching"?wechat?"已读到控件，尚未读到微信会话。请在微信打开要查看的聊天。":"正在检查窗口内容和控件变化。"
    :monitor?.content_state==="checking"?"正在核对窗口及可读取的内容…"
    :"已开启监管，尚未读到窗口内容。请检查目标窗口是否可用。";
  return <section className="sd-supervision" aria-label="后台监管设置">
    <div><Activity size={17}/><strong>后台监管</strong><span role="status">{label}</span>
      <Button size="sm" variant={enabled?"secondary":"primary"} disabled={busy || (!enabled && !ready)}
        onClick={()=>change(!enabled)}>{enabled?"停止监管":other?"切换到此窗口":"开启后台监管"}</Button>
    </div>
    <p>{note}</p>
    {enabled && monitor?.checked_at && <small>上次检查 {new Date(monitor.checked_at).toLocaleTimeString("zh-CN")} · {monitor.notification_state==="watching"?"系统通知已接入":monitor.notification_state==="access_required"?"系统通知等待 Windows 授权":"系统通知未接入"}</small>}
    {stale && reconnect && <Button size="sm" variant="secondary" disabled={busy} onClick={reconnect}>重新连接窗口</Button>}
    {permission && edit && <Button size="sm" variant="secondary" disabled={busy} onClick={edit}>调整读取许可</Button>}
  </section>;
}
