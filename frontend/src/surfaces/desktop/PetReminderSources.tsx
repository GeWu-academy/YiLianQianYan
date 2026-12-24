import {useEffect,useState} from "react";
import {getProactive,type Settings} from "../../api/proactive";
import {agendaSettingEvent,categories,enabled,setting} from "../../features/notifications/local";

const kinds=["agenda","tasks"] as const;

export default function PetReminderSources(){
  const [,refresh]=useState(0);
  const [assistant,setAssistant]=useState<Settings|null>();
  useEffect(()=>{
    let active=true;
    const load=()=>{void getProactive().then(data=>{if(active)setAssistant(data.settings);}).catch(()=>{if(active)setAssistant(null);});};
    const sync=()=>{refresh(n=>n+1);};
    load();
    window.addEventListener("storage",sync);
    window.addEventListener("proactive:changed",load);
    return ()=>{active=false;window.removeEventListener("storage",sync);window.removeEventListener("proactive:changed",load);};
  },[]);
  const status=assistant===null?"未能读取主动助手状态，请在「动态」核对。":
    !assistant?"正在读取提醒状态…":
    !assistant.enabled||assistant.paused?"请到「动态」开启或恢复主动助手。":
    assistant.quiet_start!==assistant.quiet_end?"静默时段 "+assistant.quiet_start+" 时至 "+assistant.quiet_end+" 时，期间不提醒。":"主动助手已开启。";
  return <fieldset className="pet-sources">
    <legend>与「本机通知」同步</legend>
    <div>{kinds.map(k=><label key={k}><input type="checkbox" checked={enabled(k)} onChange={event=>{
      localStorage.setItem(setting(k),event.target.checked?"on":"off");
      refresh(n=>n+1);
      if(k==="agenda")window.dispatchEvent(new Event(agendaSettingEvent));
    }}/> {categories[k]}</label>)}</div>
    <small>{status}全屏探头只显示提醒时间或确认提示。请先打开桌宠。</small>
  </fieldset>;
}
