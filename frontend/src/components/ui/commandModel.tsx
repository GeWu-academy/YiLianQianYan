import type { ReactNode } from "react";
import { Laptop, Moon, ShieldCheck, Sun } from "lucide-react";
import type { ThemeMode } from "../../theme";
import { DESKTOP_APPS } from "../layout/desktopApps";
import { getNavEntryById } from "../layout/navRegistry";
import { TRUSTED_MODULES, type ProductPreferences } from "../system/productPreferences";
import WorkspaceIcon from "./WorkspaceIcon";
import { favoritesKey, readFavorites } from "../../surfaces/desktop/desktopHomeModel";

const RECENT_COMMANDS_KEY = "cyrene_recent_commands";

export function getRecentCommandIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_COMMANDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
    return [];
  } catch {
    return [];
  }
}

export function saveRecentCommandId(id: string) {
  if (typeof id !== "string" || !id) return;
  try {
    const list = getRecentCommandIds().filter((item) => item !== id);
    list.unshift(id);
    localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(list.slice(0, 5)));
  } catch {
    // Ignore storage errors
  }
}


export type CommandItem = {
  updatedAt?: number;
  waiting?: boolean;
  snippet?: string;
  messageId?: string;
  id: string;
  title: string;
  group: string;
  icon: ReactNode;
  keywords: readonly string[];
  description?: string;
  shortcut?: string;
  appId?: string;
  local?: boolean;
} & ({ to: string } | { mode: ThemeMode });

const groupNames = { core: "工作", capability: "工具", system: "系统" };
const aliases: Record<string, string[]> = {
  chat: ["开启新对话", "新建对话", "new", "聊天"],
  connectors: ["打开连接器", "新任务", "新建任务", "task"],
  approvals: ["查看待审批操作", "approval"],
};

// Old action IDs and the navigation entries now refer to the same result.
const oldIds: Record<string, string> = {
  "action-new-chat": "nav-chat",
  "action-connectors": "nav-connectors",
  "action-approvals": "nav-approvals",
};

const commands: CommandItem[] = [
  ...DESKTOP_APPS.map(app => {
    const nav = getNavEntryById(app.id);
    return {
      id: "nav-" + app.id,
      appId: app.id,
      title: app.label,
      group: groupNames[app.group],
      to: app.to,
      description: nav?.description,
      shortcut: nav?.shortcut,
      icon: <WorkspaceIcon name={app.workspaceIcon} size={20} variant="mono" />,
      keywords: [app.id, ...(app.keywords ?? []), ...(aliases[app.id] ?? [])],
    };
  }),
  {
    id: "nav-desktop", title: "桌面", group: "工作", to: "/desktop",
    icon: <WorkspaceIcon name="home" size={20} variant="mono" />,
    keywords: ["返回桌面", "管理台", "desktop", "home"],
  },
  {
    id: "action-security-settings", title: "安全与权限设置", appId: "settings", group: "系统",
    to: "/settings?section=permissions", icon: <ShieldCheck size={19} />,
    keywords: ["打开安全与权限设置", "权限审批", "工具权限", "文件授权", "安全策略", "gateway", "permission", "风险策略"],
  },
  {
    id: "action-skills", title: "管理技能", appId:"capabilities", group:"工具", to:"/capabilities?category=skill",
    icon:<WorkspaceIcon name="capabilities" size={20} variant="mono"/>,
    description:"导入、安装和配置触发规则", keywords:["安装技能","安装skill","添加技能","导入技能","技能商店","技能管理","触发条件"],
  },
  {
    id: "pref-theme-light", title: "浅色模式", group: "切换外观", mode: "light",
    icon: <Sun size={19} />, keywords: ["主题", "白天", "light"],
  },
  {
    id: "pref-theme-dark", title: "深色模式", group: "切换外观", mode: "dark",
    icon: <Moon size={19} />, keywords: ["主题", "暗色", "夜间", "dark"],
  },
  {
    id: "pref-theme-system", title: "跟随系统外观", group: "切换外观", mode: "system",
    icon: <Laptop size={19} />, keywords: ["主题", "自动", "auto", "system"],
  },
];

export function getPaletteResults(preferences: ProductPreferences, query: string, recentIds: string[], personal:CommandItem[]=[]) {
  const hidden = new Set(preferences.navigation.filter(item => !item.visible).map(item => item.id));
  for (const module of TRUSTED_MODULES) {
    if (!module.mandatory && !preferences.enabled_modules.includes(module.id)) hidden.add(module.navigation);
  }
  const visible = commands.filter(cmd => !cmd.appId || !hidden.has(cmd.appId));
  const search = query.trim().toLowerCase();
  if (search) {
    const terms = search.split(/\s+/u);
    // A primary match such as “设置” should outrank “安全与权限设置”.
    const rank = (cmd: CommandItem) => cmd.title.toLowerCase() === search ? 0 : cmd.title.toLowerCase().includes(search) ? 1 : 2;
    return [...visible,...personal.filter(cmd=>cmd.appId&&!hidden.has(cmd.appId))].filter(cmd => {
      const text = [cmd.title, cmd.description, cmd.shortcut, cmd.group, ...cmd.keywords].join(" ").toLowerCase();
      return terms.every(term => text.includes(term));
    }).sort((a, b) => rank(a) - rank(b)).slice(0,60);
  }

  const recent = [...new Set(recentIds.map(id => oldIds[id] ?? id))];
  const remaining = visible.filter(cmd => !recent.includes(cmd.id));
  return [
    ...recent.flatMap(id => {
      const item = visible.find(cmd => cmd.id === id);
      return item ? [{ ...item, group: "最近使用" }] : [];
    }),
    ...[...Object.values(groupNames), "切换外观"].flatMap(group => remaining.filter(cmd => cmd.group === group)),
  ];
}


export const filters = {
  all: "全部", recent:"最近", chat:"对话", workspaces:"空间", capabilities:"技能", agents:"智能体", apps:"应用",
} as const;
export type Scope = keyof typeof filters;

export function savedFavorites() {
  const ids = DESKTOP_APPS.map(app => app.id);
  try { return readFavorites(localStorage.getItem(favoritesKey), ids); }
  catch { return readFavorites(null, ids); }
}

export function paletteView(preferences:ProductPreferences, scope:Scope, query:string, local:CommandItem[],
  messages:CommandItem[], recent:string[], favorites:string[]) {
  const enabled = getPaletteResults(preferences, "", recent);
  const apps = new Set(enabled.map(item => item.appId));
  const available = local.filter(item => item.appId && apps.has(item.appId));
  const byTime = (a:CommandItem,b:CommandItem) => (b.updatedAt ?? 0)-(a.updatedAt ?? 0);
  const work = available.filter(item => item.updatedAt !== undefined).sort(byTime);
  const text = query.trim();
  if (text) {
    const rows = getPaletteResults(preferences, text, [], available.filter(item =>
      scope === "all" || (scope === "apps" && item.appId === "settings") ||
      (scope === "recent" ? item.updatedAt !== undefined : item.appId === scope)));
    const matches = scope === "all" || scope === "apps" ? rows : rows.filter(row => row.local);
    const body = (scope === "all" || scope === "chat") && apps.has("chat") ? messages : [];
    return [...matches.slice(0,6), ...body, ...matches.slice(6)];
  }
  if (scope === "recent") return work;
  if (scope === "apps") return [...enabled, ...available.filter(item => item.appId === "settings")];
  if (scope !== "all") return available.filter(item=>item.appId===scope).sort(byTime);
  const waiting = work.filter(item=>item.waiting).slice(0,3).map(item=>({...item,group:"待你处理"}));
  const resume = work.filter(item=>!item.waiting).slice(0,3).map(item=>({...item,group:"继续上次"}));
  const pinned = favorites.flatMap(appId => {
    const row=enabled.find(item=>item.id==="nav-"+appId);
    return row ? [{...row,group:"常用应用"}] : [];
  });
  return [...waiting,...resume,...pinned,...enabled.filter(row=>!pinned.some(p=>p.id===row.id))];
}
