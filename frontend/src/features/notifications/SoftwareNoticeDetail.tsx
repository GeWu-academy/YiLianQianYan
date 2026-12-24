import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Clock3, Sparkles } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { listSoftware, type SoftwareSnapshot } from "../../api/software";
import { subscribeToEvents } from "../../api/events";
import Button from "../../components/ui/Button";
import { groupNotices, inbox, markRead, openInboxEvent } from "./inbox";
import { NoticeIcon } from "./MessageInbox";
import "./noticeDetail.css";

const descriptions = {
  wechat_messages_received: "当时打开的微信会话收到了新消息。",
  notification_received: "Windows 收到了这款软件的通知。",
  unread_increased: "窗口显示的未读数增加了，具体内容请在软件内查看。",
};
const fullTime = (at: number) => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });

export default function SoftwareNoticeDetail() {
  const { appId = "", noticeId = "" } = useParams();
  const path = "/desktop/apps/" + encodeURIComponent(appId);
  const navigate = useNavigate();
  const { state } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  // A later alert should never replace the event the user chose, or become read by association.
  const [group] = useState(() => {
    const records = inbox();
    const selected = records.find(item => item.id === noticeId && item.path === path);
    if (!selected) return;
    return groupNotices(records.slice(records.indexOf(selected)).filter(item => item.path === path && item.at <= selected.at))
      .find(row => row.items.some(item => item.id === selected.id));
  });
  const [snapshot, setSnapshot] = useState<SoftwareSnapshot>();
  const [error, setError] = useState(false);
  const [version, reload] = useState(0);
  useEffect(() => {
    heading.current?.focus({preventScroll:true});
    if (group?.unread) markRead(group.items);
  }, [group]);
  useEffect(() => {
    if (!group) return;
    let active = true;
    setError(false);
    void listSoftware().then(next => { if (active) setSnapshot(next); })
      .catch(() => { if (active) setError(true); });
    const connection = subscribeToEvents(event => {
      if (event.type !== "software.monitor.explained" || event.payload.registration_id !== appId) return;
      if ((event.payload.alert as {id?: string})?.id === noticeId) reload(v => v + 1);
    });
    return () => { active = false; connection.abort(); };
  }, [appId, noticeId, group, version]);

  const app = snapshot?.registrations.find(row => row.id === appId);
  const monitor = snapshot?.monitors?.find(row => row.registration_id === appId);
  const alert = [monitor?.latest, monitor?.latest_content, monitor?.latest_notification]
    .find(row => row?.id === noticeId && row.kind === group?.latest.topic);
  const item = group?.latest;
  const back = () => {
    if (state?.fromNoticeInbox) navigate(-1);
    window.dispatchEvent(new Event(openInboxEvent));
  };
  return <div className="notice-detail scrollbar-thin">
    <article aria-label="提醒详情">
      <header>
        <button className="notice-back" type="button" onClick={back}><ArrowLeft size={16}/>返回通知</button>
        {app && <Button variant="secondary" size="sm" onClick={() => navigate(path)}>查看软件<ArrowUpRight size={15}/></Button>}
      </header>
      {group && item && item.topic !== "follow_up" ? <>
        <div className="notice-heading">
          <NoticeIcon topic={item.topic}/>
          <div><h1 ref={heading} tabIndex={-1}>{item.title}</h1>
            <p>{app && !item.title.startsWith(app.name) && <span>{app.name}</span>}
              <time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleDateString("zh-CN")} {fullTime(item.at)}</time>
            </p>
          </div>
        </div>
        {!alert?.explanation && <p className="notice-description">{descriptions[item.topic]}</p>}
        {app && alert?.explanation && <section className="notice-explanation">
          <h2><Sparkles size={16}/>AI 摘要</h2><p>{alert.explanation}</p>
        </section>}
        {!!(group.items.length > 1) && <section className="notice-history">
          <h2><Clock3 size={16}/>提醒记录 <span>共 {group.items.length} 次</span></h2>
          <ol>{group.items.map((record, index) => <li key={record.id} aria-current={record.id === noticeId ? "true" : undefined}>
            <time dateTime={new Date(record.at).toISOString()}>{fullTime(record.at)}</time>
            {index === 0 ? "最近一次" : index === group.items.length - 1 ? "首次提醒" : ""}
          </li>)}</ol>
        </section>}
        {error ? <p role="alert" className="notice-status">软件状态读取失败<Button size="sm" variant="secondary" onClick={() => reload(v => v+1)}>重试</Button></p>
          : !snapshot ? <p role="status" className="notice-status">正在读取软件状态…</p>
          : !app ? <p className="notice-status">软件已移除，仅保留提醒记录。</p>
          : alert?.explaining && !alert.explanation ? <p className="notice-status" role="status">正在生成摘要…</p> : null}
      </> : <h1 tabIndex={-1} ref={heading}>这条提醒已不在列表中</h1>}
    </article>
  </div>;
}
