import { useEffect, useState } from "react";
import { Bell, CheckCheck, ChevronRight, MessageCircle, MessagesSquare, Sparkles, Settings2 } from "lucide-react";
import { listSoftware } from "../../api/software";
import { getProactive } from "../../api/proactive";
import Tabs from "../../components/ui/Tabs";
import { markRead, noticeTime, type NoticeGroup, type Topic } from "./inbox";

const icons = { wechat_messages_received: MessageCircle, notification_received: Bell, unread_increased: MessagesSquare, follow_up: Sparkles };
export function NoticeIcon({topic}: {topic: Topic}) {
  const Icon = icons[topic] ?? Bell;
  return <span className="notice-symbol" data-topic={topic}><Icon size={20} aria-hidden="true" /></span>;
}

// Resolve labels for the open list only. Do not copy software names or goal titles to notification storage.
function useSourceNames(groups: NoticeGroup[]) {
  const [names, setNames] = useState<Record<string, string>>({});
  const apps = groups.some(g => g.latest.path.startsWith("/desktop/apps/"));
  const goals = groups.some(g => g.latest.path.startsWith("/proactive?goal="));
  useEffect(() => {
    let active = true;
    const add = (entries: string[][]) => {
      if (active) setNames(old => ({...old, ...Object.fromEntries(entries)}));
    };
    if (apps) void listSoftware().then(data => add(data.registrations.map(app =>
      ["/desktop/apps/" + encodeURIComponent(app.id), app.name]))).catch(() => {});
    if (goals) void getProactive().then(data => add(data.goals.map(goal =>
      ["/proactive?goal=" + encodeURIComponent(goal.id), goal.title]))).catch(() => {});
    return () => { active = false; };
  }, [apps, goals]);
  return names;
}

interface Props {
  groups: NoticeGroup[];
  open: (group: NoticeGroup) => void;
  settings: () => void;
}
export default function MessageInbox({groups, open, settings}: Props) {
  const names = useSourceNames(groups);
  const [filter, select] = useState("notice-all");
  const unread = groups.filter(g => g.unread);
  const rows = filter === "notice-all" ? groups : unread;
  return <section className="notice-inbox" aria-label="消息提醒">
    <div className="notice-tools">
      <Tabs size="sm" variant="segment" aria-label="筛选提醒" activeId={filter} onChange={select} tabs={[
        {id:"notice-all", label:"全部", panelId:"notice-items"},
        {id:"notice-unread", label:"未读", badge:unread.length || undefined, panelId:"notice-items"},
      ]}/>
      {!!unread.length && <button type="button" className="notice-read" title="全部已读" aria-label="全部已读"
        onClick={() => markRead(unread.flatMap(g => g.items))}><CheckCheck size={17}/><span>全部已读</span></button>}
      <button type="button" title="通知设置" aria-label="通知设置" onClick={settings}><Settings2 size={18}/></button>
    </div>
    <div id="notice-items" role="tabpanel" aria-labelledby={"tab-" + filter}>
      {rows.length ? <div className="inbox-list">{rows.map(group => {
        const { latest: item, items } = group;
        const name = names[item.path];
        const source = name && !item.title.startsWith(name) ? name : "";
        const first = items[items.length - 1];
        const time = noticeTime(item.at);
        const span = noticeTime(first.at);
        const range = time === span ? time : span + " – " + time.slice(-5);
        return <button key={first.id} type="button" data-read={!group.unread} onClick={() => open(group)}>
          <NoticeIcon topic={item.topic}/>
          <span className="notice-row-text">
            <span><strong>{item.title}</strong>{items.length>1 && <small>{items.length} 次</small>}</span>
            {source && <span title={source}>{source}</span>}
          </span>
          <time dateTime={new Date(item.at).toISOString()} title={new Date(item.at).toLocaleString()}>{range}</time>
          {group.unread ? <span className="notice-dot" aria-label="未读" role="img"/> : <ChevronRight size={15} aria-hidden="true"/>}
        </button>;
      })}</div> : <div className="notice-empty" role="status"><CheckCheck size={26}/>
        <strong>{groups.length ? "没有未读提醒" : "暂无提醒"}</strong>
        {groups.length ? <button type="button" onClick={() => select("notice-all")}>查看全部</button> : null}
      </div>}
    </div>
  </section>;
}
