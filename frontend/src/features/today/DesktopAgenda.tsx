import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, CalendarDays, Check, Circle, CornerDownLeft, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { agendaPreview, clock, dayProgress, orderedReminders, type Preferences } from "./day";
import DeadlineBadge from "./DeadlineBadge";
import DayProgress from "./DayProgress";
import { useDayPlan } from "./useDayPlan";
import "./desktopAgenda.css";

interface Props {
  onPreferences?: (prefs: Preferences | undefined) => void;
}

export default function DesktopAgenda({ onPreferences }: Props = {}) {
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState(30);
  const [deadline,setDeadline]=useState("");
  const [notice, setNotice] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const onSwitch = useCallback(() => {
    setTitle("");
    setMinutes(30);
    setDeadline("");
    setNotice("");
  }, []);
  const { view, busy, error, read, save } = useDayPlan({ onSwitch });
  useEffect(() => { onPreferences?.(view?.preferences); }, [view?.preferences, onPreferences]);

  const progress = view && dayProgress(view);
  const preview=view?agendaPreview(view):[];
  const nextItem = view?.plan.upcoming?.find(t=>!preview.some(row=>row.task.id===t.id));
  const ready = Boolean(title.trim() && (minutes || deadline));
  async function add() {
    if (!ready) return;
    const next = await save(minutes ? { action: "save", title: title.trim(), minutes } : {action:"deadline",title:title.trim(),deadline});
    if (next) {
      setTitle("");
      setNotice("已添加 " + title.trim());
      field.current?.focus();
    }
  }

  return (
    <section className="desk-panel desktop-agenda" aria-labelledby="desk-agenda-title">
      <div className="da-header">
        <h2 id="desk-agenda-title"><CalendarDays size={18} aria-hidden="true"/>今日计划</h2>
        <Link to="/today?view=agenda" aria-label="查看全部今日计划">查看全部 <ArrowRight size={15} /></Link>
      </div>
      {!view && !error && <p role="status" className="da-message">正在读取计划…</p>}
      {error && <p role="alert" className="da-message">{error} <button type="button" onClick={read}>刷新计划</button></p>}
      {view && progress && <>
        <div className="da-preview">
          <DayProgress done={progress.done.length} total={progress.total} />
          {preview.length ? <ul>
            {preview.map(({task, slot}) => (
              <li key={task.id} data-done={!!task.completed}>
                <button type="button" disabled={busy || !!task.completed}
                  aria-label={(task.completed ? "已完成 " : "确认完成 ") + task.title}
                  title={task.completed ? "已完成" : "我确认这项工作已完成"}
                  onClick={async () => {
                    if (await save({ action: "finish", id: task.id })) setNotice("已完成 " + task.title);
                  }}>
                  {task.completed ? <Check size={17} /> : <Circle size={17} />}
                </button>
                <Link to={"/today?item="+encodeURIComponent(task.id)} title={task.title}>
                  <span>{task.title}</span>
                  {task.deadline_only&&!task.completed&&!!task.reminders?.length&&
                    <small className="da-reminders">提醒 {orderedReminders(task.reminders).map(clock).join(" · ")}</small>}
                </Link>
                {task.deadline_only&&!task.completed?<DeadlineBadge compact date={task.date} today={view.date}/>:
                <small title={slot?.issue ?? undefined}>{task.completed ? "已完成" : task.started ? "计时中" :
                  slot?.start == null ? "待排" : clock(slot.start)}</small>}
              </li>
            ))}
          </ul> : <div className="da-empty">
            <strong>{progress.deferred.length ? "今天可以放松一下" : "先安排一件小事"}</strong>
            <p>{progress.deferred.length ? progress.deferred.length + " 项已移到明天" : "写下要做的事，也可以只设截止日。"}</p>
          </div>}
        </div>
        {nextItem&&<Link className="da-upcoming" to={"/today?item="+encodeURIComponent(nextItem.id)} title={nextItem.title}>
          <span>待办 {view.plan.upcoming?.length} 项</span><b>{nextItem.date.slice(5).replace("-","/")}{nextItem.deadline_only?(nextItem.before?" 前":" 截止"):" 做"}　{nextItem.title}</b><ArrowRight size={14}/>
        </Link>}
        <form className="da-add" data-deadline={!minutes} onSubmit={event => { event.preventDefault(); void add(); }}>
          <Plus size={17} aria-hidden="true" />
          <input ref={field} value={title} onChange={event => setTitle(event.target.value)} maxLength={500}
            readOnly={busy} aria-label="添加今日安排" placeholder={minutes?"添加今日安排":"添加截止待办"} />
          {!minutes&&<input type="date" aria-label="截止日" value={deadline} required disabled={busy} onChange={e=>setDeadline(e.target.value)}/>}
          <select aria-label="预计用时" disabled={busy} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
            <option value={0}>仅截止</option>
            {[10, 15, 25, 30, 45, 60, 90, 120].map(value => <option key={value} value={value}>{value} 分钟</option>)}
          </select>
          <button type="submit" disabled={busy || !ready} aria-label="保存今日安排" title="保存安排 (Enter)">
            <CornerDownLeft size={16} />
          </button>
        </form>
        <span className="sr-only" role="status">{notice}</span>
      </>}
    </section>
  );
}
