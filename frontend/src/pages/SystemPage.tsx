import {useCallback, useEffect, useRef, useState} from "react";
import {useNavigate} from "react-router-dom";
import {AlertCircle, Database, FileText, RefreshCw, Server} from "lucide-react";
import {getSystemInfo,healthCheck,type RuntimeHealth} from "../api/client";
import {SystemStatusBadge} from "../components/system";
import MonitoringToolbox from "../components/system/MonitoringToolbox";
import {useVisibleRefresh} from "../components/system/useVisibleRefresh";
import PageShell from "../components/layout/PageShell";
import {clock,type SystemData} from "../features/monitor/performance";
import {HardwarePanel,ResourceCards} from "../features/monitor/ResourceCards";
import LiveChart from "../features/monitor/LiveChart";
import {usePulse} from "../features/monitor/usePulse";
import {useMonitorStore} from "../features/monitor/monitorStore";
import TokenUsagePanel from "../features/monitor/TokenUsagePanel";
import "../features/monitor/dashboard.css";

export default function SystemPage() {
  const navigate=useNavigate();
  const [data,setData]=useState<SystemData|null>(null);
  const [health,setHealth]=useState<RuntimeHealth|null>(null);
  const [loading,setLoading]=useState(true);
  const [last,setLast]=useState<number>();
  const [failed,setFailed]=useState(false);
  const [manual,trigger]=useState(0);
  const pending=useRef(false);
  const {pulse,samples,paused,offline,read,setPaused}=usePulse();

  const refresh=useCallback(async()=>{
    if(pending.current)return;
    pending.current=true;
    setLoading(true);
    try {
      const [info,service]=await Promise.allSettled([getSystemInfo(),healthCheck(true)]);
      const snapshot=info.status==="fulfilled" ? info.value as SystemData|null : null;
      if(snapshot){ setData(snapshot);setLast(Date.now()); }
      setFailed(!snapshot);
      setHealth(service.status==="fulfilled" ? service.value : null);
    } finally { pending.current=false; setLoading(false); }
  },[]);
  useVisibleRefresh(refresh);
  useEffect(()=>{
    const reset=()=>{useMonitorStore.getState().reset();void useMonitorStore.getState().refresh();};
    window.addEventListener("yilian:profile-transition",reset);
    return ()=>window.removeEventListener("yilian:profile-transition",reset);
  },[]);
  const refreshAll=()=>{
    trigger(v=>v+1);
    void refresh();
    if(!paused)void read();
    void useMonitorStore.getState().refresh();
  };
  const sample=pulse?.sample;
  const overloaded=data?.disks.filter(d=>Number(d.usage_pct)>=90)
    .sort((a,b)=>Number(b.usage_pct)-Number(a.usage_pct))
    .map(d=>d.mount.replace(/\\$/, "")+" "+d.usage_pct+"%");
  const alerts=[
    failed && ("设备状态暂时无法获取"+(last?"，保留 "+clock(last)+" 的清单":"")),
    (!loading && !health) && "服务状态暂时无法获取",
    health?.status==="degraded" && (health.database==="unavailable"?"数据库不可用，服务降级":"后端服务降级"),
    offline && ("采样连接中断"+(sample?"，当前显示 "+clock(sample.at)+" 的采样":"")),
    !offline && pulse?.memory_pressure && "内存压力较高，后台任务可能暂缓",

  ].filter(Boolean);
  return <PageShell title="系统监控" variant="workspace"
    className="page-canvas system-center-page md-dashboard" headerClassName="md-titlebar"
    contentClassName="min-h-0 flex-1 overflow-hidden"
    status={<span className="md-live-status" data-state={paused?"paused":offline?"error":!sample?"loading":"live"}>
      <i/>{paused?"暂停采样":offline?"采样中断":sample?"实时":"连接中"}
      {sample && <time>{clock(sample.at)}</time>}
    </span>}
    actions={<div className="md-actions">
      <button type="button" className="md-control" aria-label="查看日志" title="查看日志" onClick={()=>navigate("/logs")}>
        <FileText size={16}/><span>查看日志</span></button>
      <button type="button" className="md-control" aria-label="刷新系统状态" disabled={loading}
        title="刷新系统状态和用量" onClick={refreshAll}>
        <RefreshCw size={16} className={loading?"md-rotating":undefined}/><span>刷新</span></button>
    </div>}>
    <div className="system-center-scroll md-scroll min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="md-grid">
        <section className="md-services" aria-label="服务状态概览">
          <div><Server size={15}/>后端服务 <SystemStatusBadge status={health?.status} label="后端服务"/></div>
          <div><Database size={15}/>本地数据库 <SystemStatusBadge status={health?.database} label="本地数据库"/></div>
          {!!overloaded?.length && <div className="md-storage-warning" title="磁盘占用达到 90% 或以上" role="status">
            <AlertCircle size={14}/>空间紧张　{overloaded.join(" · ")}
          </div>}
          <span>{health?.version && "v"+health.version}{last && "　设备清单 "+clock(last)}</span>
        </section>
        {alerts.length>0 && <div className="md-alert" role="status" style={{color:"var(--text-primary)"}}>
          <AlertCircle size={17}/><span>{alerts.join(" · ")}</span>
          {(failed || !health || offline) && <button type="button" onClick={()=>{if(offline&&paused)setPaused(false);refreshAll();}}>重试</button>}
        </div>}
        <ResourceCards data={data} sample={sample}/>
        <MonitoringToolbox data={data} health={health} active={pulse?.active_tasks} refreshKey={manual}>
          <LiveChart samples={samples} paused={paused} offline={offline} pause={setPaused}/>
          <HardwarePanel data={data} sample={sample}/>
          <TokenUsagePanel/>
        </MonitoringToolbox>
      </div>
    </div>
  </PageShell>;
}
