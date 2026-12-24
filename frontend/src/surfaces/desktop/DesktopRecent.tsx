import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Clock3, FolderClosed, MessageCircle, Plus, ChevronDown, MessageCircleQuestion, ShieldCheck, ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { listChatHistory } from "../../api/conversations";
import { listWorkspaces } from "../../api/workspaces";
import { CONVERSATION_HISTORY_CHANGED } from "../../components/chat/conversationHistoryEvents";
import { openCommandPalette } from "../../components/ui/CommandPalette";
import { desktopHistory, recentWorkspaces, type DesktopRecentEntry } from "./desktopHomeModel";

const filters = { all: "全部", chat: "对话", spaces: "空间" };
type Filter = keyof typeof filters;
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });
const shortTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

async function spaces() {
  const response = await listWorkspaces();
  if (!response.ok) throw new Error(response.error);
  return recentWorkspaces(response.data);
}
async function chats() {
  return desktopHistory(await listChatHistory());
}

function useRecent(load: () => Promise<DesktopRecentEntry[]>) {
  const [entries, setEntries] = useState<DesktopRecentEntry[]>();
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const items = await load();
      if (current === sequence.current) { setEntries(items); setError(""); }
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [load]);
  useEffect(() => {
    const switchProfile = () => { setEntries(undefined); setError(""); void refresh(); };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("yilian:profile-transition", switchProfile);
    if (load === chats) window.addEventListener(CONVERSATION_HISTORY_CHANGED, refresh);
    return () => {
      ++sequence.current;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("yilian:profile-transition", switchProfile);
      window.removeEventListener(CONVERSATION_HISTORY_CHANGED, refresh);
    };
  }, [load, refresh]);
  return { entries, error, refresh };
}

export function useDesktopHistory(){
  return useRecent(chats);
}

export function DesktopPending({history}:{history:ReturnType<typeof useDesktopHistory>}){
  const [expanded,setExpanded]=useState(false);
  const items=history.entries?.filter(item=>item.waiting)??[];
  if(!items.length||history.error)return null;
  return <section className="desktop-pending" aria-label="待你处理">
    <div className="desktop-pending-title">
      <h2>待你处理 <span>{items.length}</span></h2>
      {items.length>1 && <button type="button" aria-expanded={expanded} aria-controls="desktop-pending-list" onClick={()=>setExpanded(value=>!value)}>
        {expanded?"收起":"查看全部"} <ChevronDown size={15} aria-hidden="true"/>
      </button>}
    </div>
    <div id="desktop-pending-list" className="desktop-pending-list">
      {(expanded?items:items.slice(0,1)).map(row=>{
        const approval=row.waiting==="waiting_approval";
        const Icon=approval?ShieldCheck:MessageCircleQuestion;
        return <Link key={row.to} to={row.to} data-approval={approval} title={row.title}>
          <span><Icon size={16} aria-hidden="true"/>{approval?"待审批":"等你回答"}</span>
          <strong>{row.title}</strong>
          <span>{approval?"核对操作":"去回答"}<ArrowRight size={16} aria-hidden="true"/></span>
        </Link>
      })}
    </div>
  </section>
}

export default function DesktopRecent({history}:{history:ReturnType<typeof useDesktopHistory>}) {
  const [kind, setKind] = useState<Filter>("all");
  const sources = { chat: history, spaces: useRecent(spaces) };
  const visible = kind === "all" ? (["chat","spaces"] as const) : [kind];
  const available = visible.flatMap(key => sources[key].entries ?? [])
    .filter(item => !item.waiting)
    .sort((a,b) => b.updatedAt-a.updatedAt);
  const rows = available.slice(0,4);
  const ready = visible.every(key => sources[key].entries && !sources[key].error);
  const today = new Date().toDateString();
  return <section className="desk-panel desktop-recent" aria-labelledby="desktop-recent-title">
    <div className="desktop-group-heading">
      <h2 id="desktop-recent-title"><Clock3 size={18} aria-hidden="true"/>最近使用</h2>
      <div className="desktop-recent-switch" role="group" aria-label="最近使用类型">
        {(Object.keys(filters) as Filter[]).map(id => <button key={id} type="button"
          aria-label={"最近"+filters[id]} aria-pressed={kind===id} onClick={()=>setKind(id)}>{filters[id]}</button>)}
      </div>
    </div>
    {visible.map(key=>{
      const {error,refresh,entries} = sources[key];
      return error ? <p key={key} className="desktop-feed-message" role="alert">{filters[key]}读取失败，{error} <button type="button" className="desktop-text-action" onClick={refresh}>重试</button></p>
        : !entries ? <p key={key} className="desktop-feed-message" role="status">正在读取{filters[key]}…</p> : null;
    })}
    {rows.length>0 && <ul key={kind} className="desktop-recent-list">{rows.map(item=>{
      const space = item.to.startsWith("/workspaces/");
      const Icon = space ? FolderClosed : MessageCircle;
      const date = new Date(item.updatedAt);
      return <li key={item.to}><Link to={item.to} title={item.title} data-space={space}>
        <Icon size={17} aria-hidden="true"/><span>{item.title}</span>
        <time dateTime={date.toISOString()}>{(date.toDateString()===today ? shortTime : shortDate).format(date)}</time>
      </Link></li>;
    })}</ul>}
    {ready && !rows.length && <p className="desktop-feed-message">{kind==="spaces" ? "还没有可继续的空间。" : history.entries?.some(row=>row.waiting) ? "需要回复的对话已放在上方的「待你处理」。" : kind==="chat" ? "还没有对话记录。" : "最近的对话和空间会出现在这里。"}</p>}
    {available.length > rows.length && <button type="button" className="desktop-feed-action" onClick={() => openCommandPalette(kind === "spaces" ? "workspaces" : kind === "chat" ? "chat" : "recent")}>
      <ArrowUpRight size={16} aria-hidden="true"/>更多{kind==="spaces" ? "空间" : kind==="chat" ? "对话" : "最近使用"}
    </button>}
    {rows.length<4 && <Link className="desktop-feed-action" to={kind==="spaces" ? "/workspaces" : "/chat"}>
      {kind==="spaces" ? <><ArrowUpRight size={16}/>打开空间</> : <><Plus size={16}/>新对话</>}
    </Link>}
  </section>;
}
