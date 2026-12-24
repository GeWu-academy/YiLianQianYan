import type { ProductEvent } from "../../api/events";

export const labels = {
  wechat_messages_received: "微信新消息",
  notification_received: "软件通知",
  unread_increased: "未读增加",
  follow_up: "小涟跟进",
};
export type Topic = keyof typeof labels;
export interface InboxItem {
  id: string;
  title: string;
  at: number;
  path: string;
  read: boolean;
  topic: Topic;
}
export interface NoticeGroup {
  latest: InboxItem;
  items: InboxItem[];
  unread: number;
}
export const inboxEvent = "yilian:inbox";
export const openInboxEvent = "yilian:open-inbox";
const key = "yilian.inbox.v1";
const legacy = new Map<string, Topic>([
  ["微信会话有新消息", "wechat_messages_received"],
  ["已连接软件收到系统通知", "notification_received"],
  ["已连接软件未读数增加", "unread_increased"],
  ["小涟有新的跟进", "follow_up"],
]);

export function inbox(): InboxItem[] {
  try {
    const stored: InboxItem[] = JSON.parse(localStorage.getItem(key) ?? "[]");
    return stored.map(item => {
      const topic = item.topic ?? legacy.get(item.title);
      return topic ? { ...item, topic, title: labels[topic] } : item;
    });
  } catch { return []; }
}
export function saveInbox(items: InboxItem[]) {
  try { localStorage.setItem(key, JSON.stringify(items.slice(0, 60))); } catch { return; }
  window.dispatchEvent(new Event(inboxEvent));
}
export function incoming(event: ProductEvent): InboxItem | undefined {
  if (!event.id) return;
  const { alert, registration_id, goal_id } = event.payload;
  if (event.type === "proactive.message") {
    const path = typeof goal_id === "string" && goal_id ? "/proactive?goal=" + encodeURIComponent(goal_id) : "/proactive";
    return { id: event.id, topic: "follow_up", title: labels.follow_up, at: event.timestamp || Date.now(), path, read: false };
  }
  if (event.type !== "software.monitor.alert" || !alert || typeof alert !== "object" ||
    typeof registration_id !== "string" || !registration_id) return;
  const { kind, id, observed_at } = alert as { kind: string; id?: string; observed_at?: number };
  if (kind !== "wechat_messages_received" && kind !== "unread_increased" && kind !== "notification_received") return;
  return {
    id: id || event.id, topic: kind, title: labels[kind], at: observed_at || event.timestamp || Date.now(),
    path: "/desktop/apps/" + encodeURIComponent(registration_id), read: false,
  };
}
export function addIncoming(event: ProductEvent) {
  const item = incoming(event);
  if (!item) return;
  const previous = inbox();
  if (previous.some(p => p.id === item.id)) return;
  saveInbox([item, ...previous]);
  return item;
}

const dayKey = (at: number) => new Date(at).toDateString();
export function groupNotices(items: InboxItem[]) {
  const groups: NoticeGroup[] = [];
  const recent = new Map<string, NoticeGroup>();
  for (const item of [...items].sort((a, b) => b.at - a.at)) {
    // Legacy follow-ups have no goal identifier. Their destination alone isn't a grouping key.
    const source = item.path === "/proactive" ? item.id : item.path;
    const key = [source, item.topic ?? item.title, dayKey(item.at)].join("|");
    const group = recent.get(key);
    if (group && group.items[group.items.length - 1].at - item.at <= 10 * 60_000) {
      group.items.push(item);
      if (!item.read) group.unread++;
    } else {
      const next = { latest: item, items: [item], unread: item.read ? 0 : 1 };
      groups.push(next);
      recent.set(key, next);
    }
  }
  return groups;
}
export function markRead(items: InboxItem[]) {
  const ids = new Set(items.map(item => item.id));
  saveInbox(inbox().map(item => ids.has(item.id) ? { ...item, read: true } : item));
}
export const noticePath = (item: InboxItem) => item.path.startsWith("/desktop/apps/")
  ? item.path + "/notifications/" + encodeURIComponent(item.id)
  : item.path;

const pad = (n: number) => String(n).padStart(2, "0");
export function noticeTime(at: number, now = new Date()) {
  const date = new Date(at);
  const clock = pad(date.getHours()) + ":" + pad(date.getMinutes());
  if (dayKey(at) === now.toDateString()) return clock;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === yesterday.toDateString()) return "昨天 " + clock;
  const year = date.getFullYear() === now.getFullYear() ? "" : date.getFullYear() + "/";
  return year + (date.getMonth() + 1) + "/" + date.getDate() + " " + clock;
}
