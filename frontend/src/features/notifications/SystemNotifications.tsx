import {useNavigate} from "react-router-dom";
import {inbox,inboxEvent,saveInbox} from "./inbox";
import {useEffect,useState} from "react";
import {Bell} from "lucide-react";
import Modal from "../../components/ui/Modal";
import Button from "../../components/ui/Button";
import {day} from "../today/day";
import {currentDesktopWindowModule,isNativeDesktop} from "../../surfaces/desktop/desktopWindows";
import {categories,deliver,enabled,send,setting,upcoming,type Kind} from "./local";
import "./notices.css";

export function PlanNotifications(){
  useEffect(()=>{
    if(!isNativeDesktop())return;
    let stopped=false;
    const check=async()=>{
      if(!enabled("agenda"))return;
      try{
        const view=await day();
        if(!stopped)for(const item of upcoming(view,new Date()))void deliver(item,view);
      }catch{/* The next scheduled check retries after reconnect. */}
    };
    void check();
    const timer=setInterval(check,30000);
    return ()=>{stopped=true;clearInterval(timer)};
  },[]);
  return null;
}

export default function SystemNotifications(){
  const navigate=useNavigate();
  const [items,change]=useState(inbox);
  useEffect(()=>{
   const sync=()=>change(inbox());
   window.addEventListener(inboxEvent,sync);window.addEventListener("storage",sync);
   return ()=>{window.removeEventListener(inboxEvent,sync);window.removeEventListener("storage",sync)};
  },[]);
  const unread=items.filter(i=>!i.read).length;
  const [open,setOpen]=useState(false);
  const [title,setTitle]=useState("忆涟千言");
  const [message,setMessage]=useState("");
  const [result,setResult]=useState("");
  const [pending,setPending]=useState(false);
  const [,refresh]=useState(0);
  if(!isNativeDesktop()||currentDesktopWindowModule())return null;
  async function post(test=false){
    setPending(true);setResult("");
    try{
      await send(test?"通知测试":title.trim(),test?"你的电脑已接通忆涟千言通知。":message.trim());
      setResult("已提交给 Windows。按 Win + N 查看通知中心。");
      localStorage.removeItem("yilian.notice.lastError");
      if(!test)setMessage("");
    }catch(e){setResult(String(e));}
    finally{setPending(false);}
  }
  return <>
    <button className="desk-notification" type="button" title="本机通知" aria-label="本机通知" aria-haspopup="dialog" onClick={()=>{
      setResult(localStorage.getItem("yilian.notice.lastError")??"");setOpen(true);
    }}><Bell size={18}/>{unread>0&&<b className="inbox-badge">{Math.min(99,unread)}</b>}</button>
    <Modal className="notice-editor" open={open} title="本机通知" onClose={()=>setOpen(false)} closeDisabled={pending}
      footer={<><Button variant="secondary" disabled={pending} onClick={()=>void post(true)}>发送测试通知</Button>
      <Button disabled={pending||!title.trim()||!message.trim()} onClick={()=>void post()}>立即发送</Button></>}>
      <section className="notice-inbox" aria-label="消息提醒">
       <div><strong>消息提醒{unread?" · "+unread+" 条未读":""}</strong>
        {!!items.length&&<><button onClick={()=>saveInbox(items.map(i=>({...i,read:true})))}>全部已读</button>
        <button onClick={()=>saveInbox([])}>清空提醒</button></>}</div>
       {items.length?<div className="inbox-list">{items.map(i=><button key={i.id} data-read={i.read} onClick={()=>{
        saveInbox(items.map(row=>row.id===i.id?{...row,read:true}:row));setOpen(false);navigate(i.path);
       }}><span>{i.title}</span><time>{new Date(i.at).toLocaleString()}</time></button>)}</div>:<p>暂无提醒。开启软件后台监管后，可在这里查看消息变化。</p>}
      </section>
      <div className="local-notices">
        <section>
        <label>标题<input value={title} maxLength={64} onChange={e=>setTitle(e.target.value)}/></label>
        <label>内容<textarea value={message} maxLength={300} rows={3} placeholder="例如，起来活动一下" onChange={e=>setMessage(e.target.value)}/></label>
        <p role="status">{result||"只发到这台电脑，通知内容可能在锁屏上显示。"}</p>
        </section>
        <section>
        <strong>自动提醒</strong>
        {(Object.keys(categories) as Kind[]).map(kind=><label key={kind}>{categories[kind]}
          <input type="checkbox" role="switch" checked={enabled(kind)} onChange={e=>{
            localStorage.setItem(setting(kind),e.target.checked?"on":"off");refresh(n=>n+1);
          }}/>
        </label>)}
        <p>应用运行时生效，静默时段暂停。自动通知隐藏任务正文和聊天内容。</p>
        </section>
      </div>
    </Modal>
  </>;
}
