import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { subscribeToEvents } from "../../api/events";
import { showToast, toastManager } from "../../components/ui/CyreneToast";
import { addIncoming, noticePath, openInboxEvent } from "../notifications/inbox";
import { deliver, eventNotice, softwareInterval } from "../notifications/local";

/** An explanation enriches the selected event in the detail view. It isn't a second notification. */
export default function SoftwareMonitorNotices() {
  const navigate = useNavigate();
  const go = useRef(navigate);
  go.current = navigate;
  useEffect(() => {
    const shown = new Map<string, number>();
    let toast: string | undefined;
    const dismiss = () => {
      if (toast) toastManager.dismiss(toast);
      toast = undefined;
    };
    const subscription = subscribeToEvents(event => {
      if (event.type !== "software.monitor.alert") return;
      const { registration_id: id, software_name: name, alert } = event.payload;
      if (typeof id !== "string" || typeof name !== "string" || !alert || typeof alert !== "object") return;
      const { kind } = alert as { kind?: string };
      const item = addIncoming(event);
      const status = kind === "process_exited" ? "已退出" : kind === "window_closed" ? "窗口已关闭" : "";
      if (!item && !status) return;
      const source = id + "/" + kind;
      const now = Date.now();
      const last = shown.get(source);
      if (last !== undefined && now - last < softwareInterval) return;
      if (document.hidden || !document.hasFocus()) {
        if (item) void deliver(eventNotice(event));
        return;
      }
      const app = "/desktop/apps/" + encodeURIComponent(id);
      if (document.fullscreenElement || document.querySelector(".notice-editor") ||
          window.location.pathname === app || window.location.pathname.startsWith(app + "/notifications/")) return;
      shown.set(source, now);
      const shortName = Array.from(name.trim());
      const label = shortName.length > 14 ? shortName.slice(0, 13).join("") + "…" : name;
      const message = item?.topic === "wechat_messages_received" ? item.title
        : label + " · " + (item?.title ?? status);
      dismiss();
      toast = showToast(message, "info", 4200, item ? {
        label: "查看", onClick: () => go.current(noticePath(item)),
      } : undefined);
    });
    window.addEventListener(openInboxEvent, dismiss);
    document.addEventListener("visibilitychange", dismiss);
    return () => {
      window.removeEventListener(openInboxEvent, dismiss);
      document.removeEventListener("visibilitychange", dismiss);
      subscription.abort();
      dismiss();
    };
  }, []);
  return null;
}
