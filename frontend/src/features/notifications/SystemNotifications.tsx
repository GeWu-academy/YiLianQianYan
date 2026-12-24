import {useNavigate} from "react-router-dom";
import {groupNotices,inbox,inboxEvent,markRead,noticePath,openInboxEvent,saveInbox} from "./inbox";
import MessageInbox from "./MessageInbox";
import {useEffect,useRef,useState} from "react";
import {ArrowLeft,Bell,Send,Trash2} from "lucide-react";
import Modal from "../../components/ui/Modal";
import Button from "../../components/ui/Button";
import {day} from "../today/day";
import {currentDesktopWindowModule,isNativeDesktop} from "../../surfaces/desktop/desktopWindows";
import {agendaSettingEvent,categories,deliver,enabled,send,setting,upcoming,type Kind} from "./local";
import "./notices.css";

export function PlanNotifications(){
  useEffect(()=>{
    if(!isNativeDesktop())return;
    let request=0;
    const check=async()=>{
      const version=++request;
      if(!enabled("agenda"))return;
      try{
        const view=await day();
        if(version===request)for(const item of upcoming(view,new Date()))void deliver(item,view);
      }catch{/* The next scheduled check retries after reconnect. */}
    };
    let timer:number;
    function tick(){
      void check();
      // Align the existing two checks per minute to the local minute boundary.
      timer=window.setTimeout(tick,30_000-Date.now()%30_000);
    }
    tick();
    const events=[agendaSettingEvent,"yilian:plan-changed","proactive:changed"];
    events.forEach(name=>window.addEventListener(name,check));
    return ()=>{
      ++request;
      clearTimeout(timer);
      events.forEach(name=>window.removeEventListener(name,check));
    };
  },[]);
  return null;
}

type Page = "inbox" | "settings" | "send";
const descriptions: Record<Kind, string> = {
  agenda: "安排提前 5 分钟，截止待办按指定时间提醒", assistant: "关注的事项有进展", tasks: "任务结束或需要你处理", software: "新消息、系统通知和未读变化",
};

export default function SystemNotifications() {
  const navigate = useNavigate();
  const [items, change] = useState(inbox);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>("inbox");
  const [toClear, confirmClear] = useState<Set<string>>();
  const [title, setTitle] = useState("忆涟千言");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState("");
  const [pending, setPending] = useState(false);
  const [, refresh] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const bell = useRef<HTMLButtonElement>(null);
  const groups = groupNotices(items);
  const unread = groups.filter(g => g.unread).length;

  function show() {
    setResult(localStorage.getItem("yilian.notice.lastError") ?? "");
    setPage("inbox");
    confirmClear(undefined);
    setOpen(true);
  }
  useEffect(() => {
    const sync = () => change(inbox());
    window.addEventListener(inboxEvent, sync);
    window.addEventListener(openInboxEvent, show);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(inboxEvent, sync);
      window.removeEventListener(openInboxEvent, show);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    if (page !== "inbox") back.current?.focus();
  }, [page]);

  if (!isNativeDesktop() || currentDesktopWindowModule()) return null;
  async function post(test = false) {
    setPending(true);
    setResult("");
    try {
      await send(test ? "通知测试" : title.trim(), test ? "本机通知已接通" : message.trim());
      setResult("已提交给 Windows，按 Win + N 查看。");
      localStorage.removeItem("yilian.notice.lastError");
      if (!test) setMessage("");
    } catch (e) { setResult(String(e)); }
    finally { setPending(false); }
  }
  function goBack() {
    confirmClear(undefined);
    setPage(page === "send" ? "settings" : "inbox");
    setResult("");
  }
  return <>
    <button className="desk-notification" type="button" ref={bell} title={unread ? "本机通知 · " + unread + " 项未读" : "本机通知"}
      aria-label="本机通知" aria-haspopup="dialog" aria-expanded={open} onClick={() => window.dispatchEvent(new Event(openInboxEvent))}>
      <Bell size={18}/>{unread > 0 && <b className="inbox-badge">{unread}</b>}
    </button>
    <Modal className="notice-editor" open={open} size="sm" title={page === "inbox" ? "本机通知" : page === "settings" ? "通知设置" : "自定义通知"}
      onClose={() => setOpen(false)} closeDisabled={pending} returnFocusRef={bell}
      footer={page === "send" ? <Button loading={pending} disabled={pending || !title.trim() || !message.trim()} onClick={() => void post()}>立即发送</Button> : undefined}>
      {page === "inbox" ? <MessageInbox groups={groups} settings={() => setPage("settings")} open={group => {
        markRead(group.items);
        setOpen(false);
        navigate(noticePath(group.latest), {state:{fromNoticeInbox:true}});
      }}/> : <div className="local-notices">
        <button className="notice-back" type="button" ref={back} disabled={pending} onClick={goBack}><ArrowLeft size={16}/>
          {page === "send" ? "返回设置" : "返回提醒"}</button>
        {page === "settings" ? <>
          <div className="notice-pref-heading"><strong>Windows 通知</strong>
            <Button variant="secondary" size="sm" disabled={pending} onClick={() => void post(true)}>发送测试通知</Button>
          </div>
          <p>仅在应用运行时推送，静默时段暂停。自动通知隐藏正文。</p>
          <section aria-label="自动提醒">
            {(Object.keys(categories) as Kind[]).map(kind => <label className="notice-toggle" key={kind}>
              <span>{categories[kind]}<small>{descriptions[kind]}</small></span>
              <input type="checkbox" aria-label={categories[kind]} role="switch" checked={enabled(kind)} onChange={event => {
                localStorage.setItem(setting(kind), event.target.checked ? "on" : "off"); refresh(n => n + 1);
                if(kind==="agenda")window.dispatchEvent(new Event(agendaSettingEvent));
              }}/>
            </label>)}
          </section>
          <div className="notice-manage">
            {toClear ? <><span>清空本机提醒记录？</span>
              <Button variant="ghost" size="sm" onClick={() => confirmClear(undefined)}>取消</Button>
              <Button variant="danger" size="sm" onClick={() => {
                saveInbox(inbox().filter(row => !toClear.has(row.id)));
                confirmClear(undefined); setPage("inbox");
              }}>确认清空</Button></> : <>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => { setResult(""); setPage("send"); }}><Send size={15}/>自定义通知</Button>
              {!!items.length && <Button variant="ghost" size="sm" disabled={pending} onClick={() => confirmClear(new Set(items.map(row => row.id)))}><Trash2 size={15}/>清空提醒</Button>}
            </>}
          </div>
        </> : <>
          <label>标题<input value={title} maxLength={64} onChange={e => setTitle(e.target.value)}/></label>
          <label>内容<textarea value={message} maxLength={300} rows={4} placeholder="例如，起来活动一下" onChange={e => setMessage(e.target.value)}/></label>
          <p>只发送到这台电脑，锁屏时可能显示内容。</p>
        </>}
        {result && <p role="status">{result}</p>}
      </div>}
    </Modal>
  </>;
}
