import type { Workspace } from "../../api/workspaces";
import type { ConversationSummary } from "../../types";

const defaultFavorites = ["chat", "workspaces", "knowledge", "memory"];

export function readFavorites(saved: string | null, available: readonly string[]): string[] {
  let value: unknown = defaultFavorites;
  if (saved !== null) {
    try { value = JSON.parse(saved); } catch { value = defaultFavorites; }
  }
  const ids: unknown[] = Array.isArray(value) ? value : defaultFavorites;
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && available.includes(id)))];
}

export function moveFavorite(ids: string[], id: string, step: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export interface DesktopRecentEntry {
  title: string;
  to: string;
  updatedAt: number;
}

function latest(entries: DesktopRecentEntry[]): DesktopRecentEntry[] {
  return entries.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
}

export function recentConversations(rows: Pick<ConversationSummary, "id" | "title" | "updated_at">[]) {
  return latest(rows.map(row => ({
    to: "/chat/" + encodeURIComponent(row.id),
    title: row.title || "未命名对话",
    updatedAt: row.updated_at,
  })));
}

export function recentWorkspaces(rows: Pick<Workspace, "id" | "name" | "status" | "updated_at">[]) {
  return latest(rows.filter(row => row.status === "active").map(row => ({
    to: "/workspaces/" + encodeURIComponent(row.id),
    title: row.name,
    updatedAt: row.updated_at,
  })));
}
