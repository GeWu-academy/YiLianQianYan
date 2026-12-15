import { NAV_ENTRIES, type NavGroupType } from "./navRegistry";
import type { WorkspaceIconName } from "../ui/WorkspaceIcon";

export interface DesktopApp {
  id: string;
  label: string;
  to: string;
  workspaceIcon: WorkspaceIconName;
  keywords?: readonly string[];
  group: NavGroupType;
}

export const DESKTOP_APPS: readonly DesktopApp[] = [
  ...NAV_ENTRIES,
  {id:"today",label:"今日计划",to:"/today",workspaceIcon:"task-calendar",group:"core",keywords:["今天","早安","日程","晚间复盘","研究"]},
  {id:"proactive",label:"动态",to:"/proactive",workspaceIcon:"task-calendar",group:"core",keywords:["小涟","主动助手","日记","跟进"]},
  { id: "approvals", label: "安全与审批", to: "/system?card=approvals", workspaceIcon: "security", group: "system", keywords: ["审批中心", "权限", "待确认"] },
  { id: "browser", label: "浏览器", to: "/browser", workspaceIcon: "workspace-switch", group: "core", keywords: ["网页"] },
  { id: "software", label: "应用管理", to: "/software", workspaceIcon: "extensions", group: "core", keywords: ["软件", "登记", "挂载"] },
  { id: "channels", label: "消息渠道", to: "/software/channels", workspaceIcon: "conversation", group: "core", keywords: ["微信", "QQ", "飞书"] },
  { id: "automations", label: "定时任务", to: "/automations", workspaceIcon: "task-calendar", group: "capability", keywords: ["提醒", "计划"] },
  { id: "setup", label: "使用向导", to: "/setup", workspaceIcon: "settings-hub", group: "system", keywords: ["初始配置", "首次使用"] },
  { id: "manual", label: "用户手册", to: "/more/manual", workspaceIcon: "knowledge-base", group: "system", keywords: ["帮助", "说明"] },
  { id: "more", label: "更多工具", to: "/more", workspaceIcon: "more", group: "system", keywords: ["插件", "学习", "创作"] },
];

export function desktopAppFor(pathname: string): DesktopApp | undefined {
  if (pathname.startsWith("/desktop/apps/")) return DESKTOP_APPS.find(app => app.id === "software");
  if (pathname.startsWith("/task-world/") || pathname === "/tasks") return DESKTOP_APPS.find(app => app.id === "connectors");
  const exact = DESKTOP_APPS.find(app => app.to === pathname);
  return exact ?? DESKTOP_APPS.find(app => pathname.startsWith(app.to + "/"));
}

export function searchDesktopApps(query: string, apps: readonly DesktopApp[] = DESKTOP_APPS) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return apps.filter(app => {
    const text = [app.label, app.id, ...(app.keywords ?? [])].join(" ").toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
}
