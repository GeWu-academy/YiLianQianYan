import {useCallback, useEffect, useRef, useState} from "react";
import {requestResult} from "../../api/transport";
import {appendSample,intervalMs,type Pulse,type Sample} from "./performance";

export function usePulse() {
  const [pulse, setPulse] = useState<Pulse>();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [paused,setPaused]=useState(false);
  const [offline,setOffline]=useState(false);
  const pending=useRef(false);
  const epoch=useRef(0);
  const read=useCallback(async()=>{
    if (pending.current || document.hidden) return;
    pending.current=true;
    const ticket=epoch.current;
    try {
      const result=await requestResult<Pulse>("GET","/api/system/pulse");
      if (ticket!==epoch.current) return;
      if (!result.ok || !result.data?.sample) { setOffline(true);return; }
      setOffline(false);
      setPulse(result.data);
      setSamples(rows=>appendSample(rows,result.data.sample));
    } finally { pending.current=false; }
  },[]);
  useEffect(()=>{
    if(paused)return;
    const tick=()=>void read();
    const visible=()=>{if(document.hidden)epoch.current++;else tick();};
    tick();
    const timer=window.setInterval(tick,intervalMs);
    document.addEventListener("visibilitychange",visible);
    return ()=>{
      epoch.current++;clearInterval(timer);
      document.removeEventListener("visibilitychange",visible);
    };
  },[paused,read]);
  return {pulse,samples,paused,offline,read,setPaused};
}
