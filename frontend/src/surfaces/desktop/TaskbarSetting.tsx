import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {CalendarDays} from "lucide-react";
import "./taskbarSetting.css";

export function TaskbarSetting(){
  const [enabled,setEnabled]=useState<boolean>();
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const native=!!window.__TAURI_INTERNALS__&&navigator.userAgent.includes("Windows");
  useEffect(()=>{
    if(!native)return;
    let active=true;
    const unlisten=listen<boolean>("taskbar-calendar:preference",event=>{if(active)setEnabled(event.payload);});
    void invoke<boolean>("taskbar_calendar_preference").then(value=>{if(active)setEnabled(value);})
      .catch(()=>{if(active)setError("无法读取任务栏设置，请检查桌面版本。");});
    return ()=>{active=false;void unlisten.then(stop=>stop()).catch(()=>undefined);};
  },[native]);
  if(!native)return null;
  async function toggle(){
    setSending(true);setError("");
    try{setEnabled(await invoke<boolean>("taskbar_calendar_preference",{enabled:!enabled}));}
    catch{setError("本次设置未保存，请重试。");}
    finally{setSending(false);}
  }
  return <div className="tc-pref">
    <button type="button" role="switch" aria-label="联动任务栏日历" aria-checked={!!enabled}
      disabled={sending||enabled===undefined} onClick={()=>void toggle()}>
      <CalendarDays size={17}/><strong>联动任务栏日历</strong><i aria-hidden="true"/>
    </button>
    <p>点击 Windows 右下角日期或按 Win + N，在日历旁查看所选日期的待办。</p>
    {error&&<span role="alert">{error}</span>}
  </div>;
}
