import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, BellOff, Clock3, MessageCircleHeart, MessagesSquare, Settings2 } from "lucide-react";
import { checkIn, updateProactive, type ProactiveInput, type Snapshot } from "../../api/proactive";
import { notifyConversationHistoryChanged } from "../../components/chat/conversationHistoryEvents";
import { showToast } from "../../components/ui";
import { SettingsDialog } from "./Dialogs";
import { localRoute } from "./presentation";
import "./proactive.css";
import "./companionOpening.css";

export default function CompanionOpening() {
  const navigate = useNavigate();
  const [data, setData] = useState<Snapshot>();
  const [settings, showSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    if (pending.current || document.hidden) return;
    const ticket = ++revision.current;
    try {
      const next = await checkIn();
      if (ticket === revision.current) setData(next);
    } catch {
      if (ticket === revision.current) setData(undefined);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onSwitch = () => { ++revision.current; setData(undefined); showSettings(false); setError(""); };
    const visible = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("proactive:changed", refresh);
    window.addEventListener("yilian:profile-transition", onSwitch);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => {
      if (!document.querySelector('[aria-modal="true"], .composer-textarea:focus')) void refresh();
    }, 120000);
    return () => {
      ++revision.current;
      window.removeEventListener("proactive:changed", refresh);
      window.removeEventListener("yilian:profile-transition", onSwitch);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function act(input: ProactiveInput) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const ticket = ++revision.current;
    try {
      const next = await updateProactive(input);
      if (ticket !== revision.current) return;
      if (input.action === "join") {
        const thread = next.invitation?.conversation_id;
        if (!thread) throw new Error("未能打开对话，请重新查看这个话题。");
        notifyConversationHistoryChanged();
        navigate("/chat/" + encodeURIComponent(thread));
        return;
      }
      setData(next);
      showSettings(false);
      if (input.action === "configure") {
        pending.current = false;
        showToast("已保存主动设置", "success");
        void refresh();
      } else {
        showToast(input.action === "later" ? "一小时内不再提起" : "这个话题已静音", "info");
      }
    } catch (cause) {
      if (ticket === revision.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!data) return null;
  const greeting = data.invitation;
  const goal = data.goals.find(item => item.id === greeting?.goal_id);
  const origin = localRoute(goal?.route ?? null);
  const enable = !data.settings.enabled;
  if (!enable && !greeting && !settings) return null;
  return <>
    {enable ? <button className="companion-opt-in" type="button" onClick={() => showSettings(true)}>
      <MessageCircleHeart size={16} aria-hidden="true"/>让小涟主动找我聊聊
    </button> : greeting && <section className="companion-opening" aria-label="小涟想和你聊聊">
      <div className="companion-opening-body">
        <MessageCircleHeart size={21} aria-hidden="true"/>
        <div><h2>{greeting.subject}</h2>
        {greeting.thought && <p>{greeting.thought}</p>}
        <p>{greeting.question}</p></div>
        <button type="button" aria-label="主动设置" title="主动设置" disabled={busy} onClick={() => showSettings(true)}><Settings2 size={16}/></button>
      </div>
      <div className="companion-options">
        <button type="button" disabled={busy} onClick={() => void act({action:"join", id:goal?.id, note:greeting.question})}>
          <MessagesSquare size={15} aria-hidden="true"/>聊一聊
        </button>
        {origin && <button type="button" disabled={busy} onClick={() => navigate(origin)}>
          {origin.startsWith("/chat/") ? "回到原对话" : "查看来源"}<ArrowUpRight size={14} aria-hidden="true"/>
        </button>}
        <button type="button" disabled={busy} onClick={() => void act({action:"later", id:goal?.id})}>
          <Clock3 size={14} aria-hidden="true"/>一小时后
        </button>
        {goal && <button type="button" title="保留跟进记录，不再主动提起" disabled={busy} onClick={() => void act({action:"mute", id:goal.id})}>
          <BellOff size={14} aria-hidden="true"/>不再提醒
        </button>}
      </div>
      {!settings && error && <p role="alert">{error} <button type="button" onClick={() => {setError(""); void refresh();}}>刷新</button></p>}
    </section>}
    {settings && <SettingsDialog settings={enable ? {...data.settings, enabled:true, paused:false, dialogue:true, tone:"companion"} : data.settings}
      workspaces={[]} busy={busy} error={error} close={() => {showSettings(false); setError("");}} submit={input => void act(input)}/>}
  </>;
}
