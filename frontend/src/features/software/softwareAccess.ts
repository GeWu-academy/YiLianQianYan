import type { SoftwareRegistration, SoftwareSession, SoftwareSnapshot } from "../../api/software";
import { softwareSessionActive } from "./softwarePolicy";

export function softwareAccessHint(app: SoftwareRegistration, session?: SoftwareSession) {
  if (!session || !softwareSessionActive(session)) return "";
  if (session.state === "stopped") return "AI 会话已停止。请先恢复会话。";
  if (session.state !== "active") return "";
  if (!app.allow_observe) return "控件观察已关闭，AI 看不到这个窗口。";
  if (app.adapter === "wechat" && !app.allow_content) return "正文读取已关闭，AI 无法读取当前微信会话。";
  if (!app.allow_content && !app.allow_window_ocr) return "目前只允许查看控件名称和结构，无法读取正文。";
  if (!app.allow_window_ocr && app.allow_content) return "只能读取控件提供的正文，画面中的文字需另开识别许可。";
  return "";
}

type AccessRequest = { sessionId?: string; app?: string; wechat: boolean };

export function softwareAccessIssue(name: string, args: Record<string, unknown>, result: string) {
  if (!name.startsWith("software_") || name === "software_wechat_send") return;
  const original = result.split(/\r?\n/, 1)[0];
  const message = /没有匹配且允许观察的软件窗口|当前对话没有可操作的微信连接/.test(original)
    ? "请检查软件是否已连接、所属项目和当前许可。"
    : /software_observation_not_authorized|尚未开启.*观察|未允许.*观察/.test(original)
    ? "未允许 AI 观察窗口控件。"
    : /software_content_not_authorized|窗口正文读取/.test(original)
      ? "未允许读取聊天正文。"
      : /window_ocr_not_authorized|尚未允许识别整个窗口/.test(original)
        ? "未允许识别窗口画面中的文字。"
        : /software_actions_not_authorized|尚未开放草稿操作/.test(original)
          ? "填写或操作控件需要观察和控件操作许可。"
          : "";
  if (!message) return;
  const target = args.target as { session_id?: unknown } | undefined;
  const app = typeof args.app === "string" ? args.app.trim() : undefined;
  const request: AccessRequest = {
    sessionId: typeof target?.session_id === "string" ? target.session_id : undefined,
    app,
    wechat: name === "software_wechat_draft" || args.read_chat === true || /^(微信|wechat|weixin)$/i.test(app ?? ""),
  };
  return {message, request};
}

export function permissionRegistration(snapshot: SoftwareSnapshot, request: AccessRequest) {
  if (request.sessionId) {
    const session = snapshot.sessions.find(item => item.id === request.sessionId);
    return snapshot.registrations.find(item => item.id === session?.registration_id);
  }
  const matches = snapshot.registrations.filter(item =>
    request.wechat ? item.adapter === "wechat" : request.app && item.name === request.app);
  return matches.length === 1 ? matches[0] : undefined;
}
