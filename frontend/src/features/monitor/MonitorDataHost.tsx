import {useEffect, useMemo, useState} from "react";
import {useLocation} from "react-router-dom";
import type {LlmUsageReport} from "../../types";
import {useMonitorStore} from "./monitorStore";
import {useFloatingPublisher} from "../voice/floatingSurface";

export interface MonitorProjection {
  report: LlmUsageReport | null;
  error: string;
  from: string;
  to: string;
  refreshedAt: number | null;
  busy: boolean;
}


export function UsageSummary({ report }: { report: LlmUsageReport }) {
  const hasUnknownTotal = report.known_usage_count === 0 && (report.unknown_usage_count > 0 || report.pending_attempt_count > 0);
  return <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
    <div><strong className="text-2xl tabular-nums">{hasUnknownTotal ? "—" : report.total_tokens.toLocaleString()}</strong> <span className="text-xs text-[var(--text-secondary)]">已报告 Token</span></div>
    {report.unknown_usage_count > 0 && <span className="text-xs">未知用量 {report.unknown_usage_count} 次</span>}
    {report.failed_attempt_count > 0 && <span className="text-xs text-[var(--danger)]">失败 {report.failed_attempt_count} 次</span>}
    {report.pending_attempt_count > 0 && <span className="text-xs" role="status">进行中 {report.pending_attempt_count} 次</span>}
  </div>;
}


export function useUsageRefresh(visible:boolean, overlay=false) {
  const {from,to,modelId,refresh}=useMonitorStore();
  useEffect(()=>{
    if(!visible)return;
    const tick=()=>{ if(overlay || !document.hidden)void refresh(); };
    tick();
    const timer=window.setInterval(tick,5000);
    document.addEventListener("visibilitychange",tick);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",tick);};
  },[visible,overlay,refresh,from,to,modelId]);
}

/** Mount once in the main application, including while the user is in a call. */
export function MonitorDataHost() {
  const { report, error, from, to, refreshedAt, busy, refresh } = useMonitorStore();
  const [overlayOpen,setOverlayOpen]=useState(false);
  const {pathname}=useLocation();
  useUsageRefresh(overlayOpen && pathname!=="/system", true);
  useEffect(()=>{
    if(pathname==="/system")return;
    const reset=()=>{useMonitorStore.getState().reset();if(overlayOpen)void refresh();};
    window.addEventListener("yilian:profile-transition",reset);
    return ()=>window.removeEventListener("yilian:profile-transition",reset);
  },[overlayOpen,pathname,refresh]);
  const projection = useMemo(() => ({ report, error, from, to, refreshedAt, busy }), [report,error,from,to,refreshedAt,busy]);
  useFloatingPublisher<MonitorProjection>("monitor", projection, action => { if (action === "opened") setOverlayOpen(true); else if (action === "close") setOverlayOpen(false); else if (action === "refresh") void refresh(); });
  return null;
}
