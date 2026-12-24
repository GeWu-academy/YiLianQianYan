import { useEffect, useRef, useState, type RefObject, type MutableRefObject } from "react";
import { ArrowRight, CalendarDays, Dices, Search, Sparkles } from "lucide-react";
import {openCommandPalette} from "../../components/ui/CommandPalette";
import { useNavigate, useOutletContext } from "react-router-dom";
import { dayGreeting, type Preferences } from "../../features/today/day";
import { insertSuggestion } from "../../components/chat/composerSuggestion";
import DesktopFileHandoff from "./DesktopFileHandoff";
import LakeScene from "./LakeScene";
import "./desktopStart.css";

const prompts = [
  "给我三个只需要 15 分钟就能开始的创意挑战。",
  "一起设计一场周末微旅行，先问我出发地和预算。",
  "用一幅生活中的画面解释【概念】，再考我一道题。",
  "帮我把【目标】拆成今天就能完成的三个小步骤。",
  "我们来玩故事接龙，你先写一个出人意料的开头。",
  "扮演一位好奇的读者，针对【主题】问我三个有趣的问题。",
  "把【一段经历】写成一封寄给明年自己的信。",
  "陪我做一次头脑风暴，给【问题】想三个反常规的解法。",
];
const date = new Intl.DateTimeFormat("zh-CN",{month:"long",day:"numeric"});
const weekday = new Intl.DateTimeFormat("zh-CN",{weekday:"long"});

interface StartProps {
  surface: RefObject<HTMLElement>;
  blocked: boolean;
  preferences?: Preferences;
}
export default function DesktopStart({surface,blocked,preferences}: StartProps) {
  const [now, setNow] = useState(()=>new Date());
  const saved = useOutletContext<MutableRefObject<string>>();
  const [draft, update] = useState(saved.current);
  function setDraft(value: string) {
    saved.current=value;
    update(value);
  }
  const index = useRef(Math.floor(Math.random()*prompts.length));
  const last = useRef<ReturnType<typeof insertSuggestion>["template"]>();
  const field = useRef<HTMLTextAreaElement>(null);
  const go = useNavigate();
  useEffect(()=>{
    const reset=()=>{setDraft(""); last.current=undefined;};
    const timer=setInterval(()=>setNow(new Date()),60000);
    window.addEventListener("yilian:profile-transition",reset);
    return ()=>{clearInterval(timer);window.removeEventListener("yilian:profile-transition",reset);};
  },[]);
  const inspire = () => {
    const next=insertSuggestion(draft,{template:prompts[index.current]},last.current);
    last.current=next.template;
    index.current=(index.current+1)%prompts.length;
    setDraft(next.value);
    requestAnimationFrame(()=>{
      field.current?.focus();
      field.current?.setSelectionRange(next.start,next.end);
    });
  };
  const start = () => {
    go("/chat", { state: draft.trim() ? {suggestedText:draft} : null });
    saved.current="";
  };
  const name = preferences?.name?.trim();
  return <section className="desktop-start" aria-label="和小涟开始对话" data-motion={preferences?.motion}>
    <LakeScene inspire={inspire}/>
    <div className="lake-content">
      <time className="lake-date"><CalendarDays size={16}/>{date.format(now)}　{weekday.format(now)}</time>
      <h1 id="desktop-home-title" aria-label="桌面管理台">
        {preferences?.greeting === false ? "想做点什么？" : name ? dayGreeting(now.getHours())+"，"+name : dayGreeting(now.getHours())+"，想做点什么？"}
      </h1>
      <div className="lake-draft">
        <Sparkles size={21} aria-hidden="true"/>
        <textarea rows={1} ref={field} value={draft} aria-label="对话草稿" placeholder="和小涟聊聊，或交给我一件事…"
          onChange={e=>setDraft(e.target.value)}
          onKeyDown={e=>{
            if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
              e.preventDefault();start();
            }
          }}/>
        <button type="button" className="lake-next" onClick={start} title="到对话中继续编辑" aria-label="打开对话继续编辑">{draft.trim() && <span>去对话</span>}<ArrowRight size={20}/></button>
      </div>
      <div className="lake-tools">
        <button type="button" className="lake-search" onClick={() => openCommandPalette("all", draft.trim())} aria-label="搜索应用和历史内容" title={draft.trim() ? "用这段草稿查找已有内容" : "搜索应用和历史内容 (Ctrl+K)"}>
          <Search size={16} aria-hidden="true"/>查找<kbd>Ctrl K</kbd>
        </button>
        <button type="button" onClick={inspire} title="抽取一条灵感，填入草稿"><Dices size={17}/>{last.current?.value===draft?"换个灵感":"找点灵感"}</button>
        <DesktopFileHandoff surface={surface} blocked={blocked} text={draft} onTransferred={()=>setDraft("")}/>
      </div>
    </div>
  </section>;
}
