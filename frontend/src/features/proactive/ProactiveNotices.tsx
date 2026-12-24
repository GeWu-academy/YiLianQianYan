import {addIncoming,openInboxEvent} from "../notifications/inbox";
import {deliver,eventNotice} from "../notifications/local";
import {useEffect, useRef} from "react";
import {relayProactiveNotice} from "../../surfaces/desktop/desktopPetChat";
import {useNavigate} from "react-router-dom";
import {subscribeToEvents, type ProductEvent} from "../../api/events";
import {notifyConversationHistoryChanged} from "../../components/chat/conversationHistoryEvents";
import {showToast, toastManager} from "../../components/ui/CyreneToast";

interface Notice {
  conversation: string;
  message: string;
  path: string;
}

export function acceptProactiveNotice(event: ProductEvent, seen: Set<string>): Notice | null {
  if (event.type !== "proactive.message" || !event.id || seen.has(event.id)) return null;
  const {conversation_id: conversation, title, goal_id: goal} = event.payload;
  if (typeof conversation !== "string" || !/^proactive-[a-f0-9]{64}$/.test(conversation)
    || typeof title !== "string" || !title.trim() || typeof goal !== "string" || !goal) return null;
  seen.add(event.id);
  if (seen.size > 128) seen.delete(seen.values().next().value!);
  const heading = Array.from(title.trim().replace(/\s+/g," "));
  return {
    conversation,
    message: "小涟跟进 · " + heading.slice(0, 28).join("") + (heading.length > 28 ? "…" : ""),
    path: "/chat/" + encodeURIComponent(conversation),
  };
}

/** The assistant posts to a dedicated local thread before publishing this event.
 * Never replay hidden popups when the user returns or submit a synthetic turn. */
export default function ProactiveNotices() {
  const navigate = useNavigate();
  const go = useRef(navigate);
  go.current = navigate;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    let toast: string | undefined;
    const dismiss = () => {
      if (toast) toastManager.dismiss(toast);
      toast = undefined;
    };
    const subscription = subscribeToEvents(event => {
      const notice = acceptProactiveNotice(event, seen.current);
      if (!notice) return;
      addIncoming(event);
      void deliver(eventNotice(event));
      notifyConversationHistoryChanged();
      dismiss();
      const path = window.location.pathname;
      if (!document.hidden && path === notice.path) {
        void import("../execution/chatRuntime").then(({chatRuntime}) => {
          if (!subscription.signal.aborted && window.location.pathname === notice.path)
            return chatRuntime.refresh(notice.conversation);
        });
        return;
      }
      if (document.fullscreenElement || document.querySelector(".notice-editor") || (!document.hidden && path === "/proactive")) return;
      if (relayProactiveNotice(notice.conversation) || document.hidden) return;
      toast = showToast(notice.message, "info", 6500, {
        label: "继续聊", onClick: () => go.current(notice.path),
      });
    });
    document.addEventListener("visibilitychange", dismiss);
    window.addEventListener(openInboxEvent, dismiss);
    return () => {
      subscription.abort();
      document.removeEventListener("visibilitychange", dismiss);
      window.removeEventListener(openInboxEvent, dismiss);
      dismiss();
    };
  }, []);
  return null;
}
