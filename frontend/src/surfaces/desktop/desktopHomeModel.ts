import type { Workspace } from "../../api/workspaces";
import type { ConversationSummary } from "../../types";

const defaultFavorites = ["chat", "workspaces", "knowledge", "memory", "connectors", "agents", "capabilities"];
export const favoritesKey = "yilian.desktop.favoriteApps.v1";

export function readFavorites(saved: string | null, available: readonly string[]): string[] {
  let value: unknown = defaultFavorites;
  if (saved !== null) {
    try { value = JSON.parse(saved); } catch { value = defaultFavorites; }
  }
  const ids: unknown[] = Array.isArray(value) ? value : defaultFavorites;
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && available.includes(id)))];
}

export function moveFavorite(ids: string[], id: string, step: number): string[] {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

export interface DesktopRecentEntry {
  title: string;
  to: string;
  updatedAt: number;
  waiting?: "waiting_input" | "waiting_approval";
}
export function historyDestination(row:Pick<ConversationSummary,"id"|"run_status">){
  return "/chat/"+encodeURIComponent(row.id)+(row.run_status==="waiting_approval"?"?review=1":"");
}

export function desktopHistory(rows:Pick<ConversationSummary,"id"|"title"|"updated_at"|"run_status">[]):DesktopRecentEntry[]{
  return rows.map(row=>({
    title:row.title||"未命名对话",
    to:historyDestination(row),
    updatedAt:row.updated_at,
    waiting:row.run_status==="waiting_input"||row.run_status==="waiting_approval"?row.run_status:undefined
  })).sort((a,b)=>b.updatedAt-a.updatedAt);
}

function byUpdateTime(entries: DesktopRecentEntry[]): DesktopRecentEntry[] {
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function recentConversations(rows: Pick<ConversationSummary, "id" | "title" | "updated_at">[]) {
  return desktopHistory(rows).slice(0,4);
}

export function recentWorkspaces(rows: Pick<Workspace, "id" | "name" | "status" | "updated_at">[]) {
  return byUpdateTime(rows.filter(row => row.status === "active").map(row => ({
    to: "/workspaces/" + encodeURIComponent(row.id),
    title: row.name,
    updatedAt: row.updated_at,
  })));
}
