import { useEffect } from "react";
import { chatRuntime } from "../../features/execution/chatRuntime";
import type { ConversationActivity } from "../../features/execution/conversationRuntime";
import { currentDesktopWindowModule, openDesktopWindow } from "./desktopWindows";
import { showToast } from "../../components/ui/CyreneToast";
import { subscribeToEvents, type ProductEvent } from "../../api/events";
import {getProactive} from "../../api/proactive";
import {enabled} from "../../features/notifications/local";
import {readPetPreferences} from "./petPreferences";
import { managementRequest } from "../../api/productManagement";

const CHANNEL = "yilian-desktop-pet-chat";
export type TaskNotice = { label: string; open?: () => void; reminder?:boolean; fullscreenOnly?:boolean };
export function withinQuietHours(hour:number,start:number,end:number){
  return start<=end?hour>=start&&hour<end:hour>=start||hour<end;
}
export function relayToday(){return forward?.("today")??false;}
let forward: ((conversation:string) => boolean) | undefined;

// This is a local handoff to the existing main-window bridge. The conversation
// ID, title and message text never travel to the pet or other webviews.
export function relayProactiveNotice(conversation:string): boolean {
  return forward?.(conversation) ?? false;
}
type ChatMessage = ConversationActivity | "sync" | "sync-request" |
  { kind: "attach" | "detach"; id: string } | { kind: "work-activity"; activity: ConversationActivity } |
  { kind: "progress" | "open-progress"; ticket: string; today?:boolean; reminder?:string; fullscreenOnly?:boolean } |
  { kind: "task"; notice: TaskNotice } | {kind:"pressure"; lowMemory:boolean};

function taskNotice(event: ProductEvent): TaskNotice | undefined {
  if (event.type === "task.execution.waiting_approval") return { label: "工作流等待确认",reminder:true };
  if (event.type === "task.execution.succeeded") return { label: "工作流步骤完成" };
  if (event.type === "task.execution.failed") return { label: "工作流步骤未完成" };
  if (event.type !== "automation.personal.updated") return;
  if (event.payload.status === "completed") return { label: "个人助手任务完成" };
  if (event.payload.status === "failed") return { label: "个人助手任务未完成" };
  if (["waiting_input", "waiting_approval"].includes(String(event.payload.status))) {
    return { label: "个人助手等待确认",reminder:true };
  }
}

export function useDesktopPetChatBridge(mainSurface: boolean) {
  const chatWindow = currentDesktopWindowModule() === "chat";
  useEffect(() => {
    if (!chatWindow) return;
    const channel = new BroadcastChannel(CHANNEL);
    const publish = (activity: ConversationActivity) => channel.postMessage({kind:"work-activity",activity} satisfies ChatMessage);
    const stop = chatRuntime.subscribeActivity(publish);
    const leave = () => publish("idle");
    channel.onmessage = event => {if (event.data === "sync" || event.data === "sync-request") publish(chatRuntime.currentActivity());};
    window.addEventListener("pagehide", leave);
    publish(chatRuntime.currentActivity());
    return () => {window.removeEventListener("pagehide", leave);stop();leave();channel.close();};
  }, [chatWindow]);
  useEffect(() => {
    if (!mainSurface || !window.__TAURI_INTERNALS__) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen("desktop-pet:open-chat", () => {
        if (active) void openDesktopWindow("/chat").catch(error => showToast("无法打开对话：" + String(error),"error"));
      }))
      .then(dispose => { if (active) unlisten = dispose; else dispose(); })
      .catch(() => undefined);
    return () => { active = false; unlisten?.(); };
  }, [mainSurface]);
  useEffect(() => {
    if (!mainSurface || !window.__TAURI_INTERNALS__) return;
    const channel = new BroadcastChannel(CHANNEL);
    let workActivity: ConversationActivity = "idle";
    const inProgress = (value: ConversationActivity) => ["thinking","speaking","waiting"].includes(value);
    const publish = (activity: ConversationActivity) => {
      const current = [activity, chatRuntime.currentActivity(), workActivity].find(inProgress);
      channel.postMessage(current ?? activity);
    };
    const unsubscribe = chatRuntime.subscribeActivity(publish);
    const subscribers = new Set<string>();
    let events: AbortController | undefined;
    let active = true;
    let unlisten: (() => void) | undefined;
    let progress: {ticket:string; path:string; expires:number} | undefined;
    const send = (conversation:string) => {
      const today=conversation==="today";
      if (!active || !subscribers.size || (!today && !/^proactive-[a-f0-9]{64}$/.test(conversation))) return false;
      const ticket = crypto.randomUUID();
      progress = {ticket,path:today?"/today":"/chat/"+conversation,expires:Date.now()+15000};
      channel.postMessage({kind:"progress",ticket,...(today?{today:true}:{})} satisfies ChatMessage);
      return true;
    };
    forward = send;
    const alerts=new Set<string>();
    async function alert(path:"/today"|"/system?card=approvals"|"/automations",label:string,fullscreenOnly=false){
      if(!active||!subscribers.size)return;
      const category=path==="/today"?"agenda":"tasks";
      if(!enabled(category)||(fullscreenOnly&&!readPetPreferences().fullscreenReminders))return;
      const key=path+"/"+label+"/"+Math.floor(Date.now()/60000);
      if(alerts.has(key))return;
      if(alerts.size>32)alerts.clear();
      alerts.add(key);
      try{
        const view=await getProactive();
        const {quiet_start,quiet_end,enabled:running,paused}=view.settings;
        if(!active||!subscribers.size||!enabled(category)||paused||!running||
          withinQuietHours(new Date().getHours(),quiet_start,quiet_end))return;
        const only=fullscreenOnly||view.activity==="quiet";
        if(only&&!readPetPreferences().fullscreenReminders)return;
        const ticket=crypto.randomUUID();
        progress={ticket,path,expires:Date.now()+15000};
        channel.postMessage({kind:"progress",ticket,reminder:label,fullscreenOnly:only} satisfies ChatMessage);
      }catch{alerts.delete(key);}
    }
    const agendaDue=(event:Event)=>{
      const data=(event as CustomEvent<{message:string;fullscreenOnly:boolean}>).detail;
      if(/^([01]\d|2[0-3]):[0-5]\d (待办提醒|日程即将开始)$/.test(data.message))void alert("/today",data.message,data.fullscreenOnly);
    };
    window.addEventListener("yilian:pet-agenda-due",agendaDue);
    const stopEvents = () => { progress=undefined; events?.abort(); events = undefined; };
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<boolean>("desktop-pet:open-changed", event => {
        if (!event.payload) { subscribers.clear(); stopEvents(); }
      }))
      .then(dispose => { if (active) unlisten = dispose; else dispose(); })
      .catch(() => undefined);
    channel.onmessage = ({ data }: MessageEvent<ChatMessage>) => {
      if (typeof data === "object" && data?.kind === "open-progress") {
        if (!progress || progress.ticket!==data.ticket || Date.now()>=progress.expires) return;
        const path=progress.path;
        progress=undefined;
        void openDesktopWindow(path).catch(error=>showToast("无法打开主动对话："+String(error),"error"));
        return;
      }
      if (typeof data === "object" && data.kind === "work-activity") {
        workActivity = data.activity;
        publish(workActivity);
        return;
      }
      if (typeof data === "object" && data.kind === "attach") {
        subscribers.add(data.id);
        events ??= subscribeToEvents(event => {
          if (event.type === "resource.pressure.changed") {
            channel.postMessage({kind:"pressure",lowMemory:event.payload.low_memory===true} satisfies ChatMessage);
          }
          const notice = taskNotice(event);
          if(notice?.reminder){
            void alert(event.type==="task.execution.waiting_approval"?"/system?card=approvals":"/automations",notice.label);
          }else if(notice) channel.postMessage({ kind: "task", notice } satisfies ChatMessage);
        },undefined,state=>{
          if(state!=="connected")return;
          void managementRequest<{low_memory:boolean}>("GET","/api/v1/resources/policy").then(policy=>{
            if(active && subscribers.size) channel.postMessage({kind:"pressure",lowMemory:policy.low_memory} satisfies ChatMessage);
          }).catch(()=>undefined);
        });
        return;
      }
      if (typeof data === "object" && data.kind === "detach") {
        subscribers.delete(data.id);
        if (!subscribers.size) stopEvents();
        return;
      }
      if (data !== "sync") return;
      const activity = chatRuntime.currentActivity();
      if (inProgress(activity) || inProgress(workActivity)) publish(activity);
    };
    channel.postMessage("sync-request");
    return () => {
      window.removeEventListener("yilian:pet-agenda-due",agendaDue);
      if (forward === send) forward=undefined;
      active=false;
      unlisten?.(); unsubscribe(); stopEvents(); channel.close();
    };
  }, [mainSurface]);
}

export function useDesktopPetChatActivity(onActivity: (activity: ConversationActivity) => void, onTask?: (notice: TaskNotice) => void, onPressure?: (low:boolean)=>void) {
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    const channel = new BroadcastChannel(CHANNEL);
    const id = crypto.randomUUID();
    const attach = () => {
      if (onTask) channel.postMessage({ kind: "attach", id } satisfies ChatMessage);
      channel.postMessage("sync");
    };
    const detach = () => { channel.postMessage({ kind: "detach", id } satisfies ChatMessage); };
    channel.onmessage = ({ data }: MessageEvent<ChatMessage>) => {
      if (data === "sync-request") attach();
      else if (typeof data === "string" && data !== "sync") onActivity(data);
      else if (typeof data === "object" && data?.kind === "progress") {
        onTask?.({label:data.reminder??(data.today?"今日计划已准备好":"有新进展"),
          reminder:!!data.reminder,fullscreenOnly:data.fullscreenOnly,open:()=>{
          channel.postMessage({kind:"open-progress",ticket:data.ticket} satisfies ChatMessage);
        }});
      }
      else if (typeof data === "object" && data.kind === "task") onTask?.({label:data.notice.label});
      else if (typeof data === "object" && data.kind === "pressure") onPressure?.(data.lowMemory);
    };
    if (onTask) window.addEventListener("pagehide", detach);
    attach();
    return () => {
      if (onTask) { window.removeEventListener("pagehide", detach); detach(); }
      channel.close();
    };
  }, [onActivity, onTask, onPressure]);
}
