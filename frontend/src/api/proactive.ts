import { requestResult } from "./transport";

export interface Settings {
  enabled: boolean;
  paused: boolean;
  dialogue: boolean;
  idle_review: boolean;
  sources: string[];
  daily_limit: number;
  idle_minutes: number;
  quiet_start: number;
  quiet_end: number;
  tone: "balanced" | "brief" | "companion";
  model_review: boolean;
}
export interface Goal {
  id: string;
  kind: string;
  workspace_id: string | null;
  title: string;
  evidence: string;
  action: string;
  next: string;
  route: string | null;
  priority: number;
  status: "tracking" | "reviewed" | "waiting" | "done" | "stopped";
  muted: boolean;
  created_at: number;
  updated_at: number;
  conversation_id: string | null;
  automation_id?: string | null;
  review: string | null;
}
export interface Activity {
  id: string;
  goal_id: string;
  title: string;
  summary: string;
  at: number;
  kind: string;
}
export interface Snapshot {
  settings: Settings;
  goals: Goal[];
  events: Activity[];
  last_checked_at: number | null;
  activity: "idle" | "busy" | "quiet" | "unknown";
  used_today: number;
}
export type GoalAction = "mute" | "unmute" | "stop" | "reopen" | "done" | "review" | "chat" | "delegate";
export type ProactiveInput =
  | { action:"configure"; settings:Settings }
  | { action:"pause" | "resume" | "scan" }
  | { action:"create"; title:string; workspace_id?:string }
  | { action:GoalAction; id:string }
  | { action:"feedback"; id:string; note:string };

async function snapshot(input?: ProactiveInput): Promise<Snapshot> {
  const reply = await requestResult<Snapshot>(input ? "POST" : "GET", "/api/proactive", input);
  if (!reply.ok) throw new Error(reply.error);
  if (!reply.data?.settings || !Array.isArray(reply.data.goals) || !Array.isArray(reply.data.events)) {
    throw new Error("没有收到完整的主动助手状态，请刷新核对。");
  }
  return reply.data;
}
export const getProactive = () => snapshot();
export async function updateProactive(input: ProactiveInput) {
  const state = await snapshot(input);
  window.dispatchEvent(new CustomEvent("proactive:changed", { detail: state }));
  return state;
}
