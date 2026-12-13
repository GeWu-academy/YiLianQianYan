import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Clock3, FolderClosed, MessageCircle, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { listChatHistory } from "../../api/conversations";
import { listWorkspaces } from "../../api/workspaces";
import { CONVERSATION_HISTORY_CHANGED } from "../../components/chat/conversationHistoryEvents";
import { recentConversations, recentWorkspaces, type DesktopRecentEntry } from "./desktopHomeModel";

type RecentKind = "chat" | "spaces";
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });

function RecentList({ kind }: { kind: RecentKind }) {
  const isChat = kind === "chat";
  const [entries, setEntries] = useState<DesktopRecentEntry[]>();
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      let items;
      if (isChat) items = recentConversations(await listChatHistory());
      else {
        const response = await listWorkspaces();
        if (!response.ok) throw new Error(response.error);
        items = recentWorkspaces(response.data);
      }
      if (current === sequence.current) { setEntries(items); setError(""); }
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [isChat]);
  useEffect(() => {
    const switchProfile = () => { setEntries(undefined); setError(""); void refresh(); };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("yilian:profile-transition", switchProfile);
    if (isChat) window.addEventListener(CONVERSATION_HISTORY_CHANGED, refresh);
    return () => {
      ++sequence.current;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("yilian:profile-transition", switchProfile);
      window.removeEventListener(CONVERSATION_HISTORY_CHANGED, refresh);
    };
  }, [isChat, refresh]);

  const Icon = isChat ? MessageCircle : FolderClosed;
  return <>
    {error ? <p className="desktop-feed-message" role="alert">读取失败：{error} <button type="button" className="desktop-text-action" onClick={refresh}>重试</button></p>
      : !entries ? <p className="desktop-feed-message" role="status">正在读取…</p>
      : entries.length ? <ul className="desktop-recent-list">{entries.map(item =>
        <li key={item.to}><Link to={item.to} title={item.title}>
          <Icon size={16} aria-hidden="true" />
          <span>{item.title}</span>
          <time dateTime={new Date(item.updatedAt).toISOString()}>{shortDate.format(item.updatedAt)}</time>
        </Link></li>)}</ul>
      : <p className="desktop-feed-message">{isChat ? "还没有对话记录。" : "还没有可继续的空间。"}</p>}
    <Link className="desktop-feed-action" to={isChat ? "/chat" : "/workspaces"}>
      {isChat ? <Plus size={15} /> : <ArrowUpRight size={15} />}{isChat ? "新对话" : "打开空间"}
    </Link>
  </>;
}

export default function DesktopRecent() {
  const [kind, setKind] = useState<RecentKind>("chat");
  return <section className="desktop-recent" aria-labelledby="desktop-recent-title">
    <h2 id="desktop-recent-title"><Clock3 size={16} aria-hidden="true" />最近使用</h2>
    <div className="desktop-recent-switch" role="group" aria-label="最近使用类型">
      <button type="button" aria-pressed={kind === "chat"} onClick={() => setKind("chat")}>最近对话</button>
      <button type="button" aria-pressed={kind === "spaces"} onClick={() => setKind("spaces")}>最近空间</button>
    </div>
    <RecentList key={kind} kind={kind} />
  </section>;
}
