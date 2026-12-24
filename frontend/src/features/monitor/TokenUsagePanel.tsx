import {useEffect, useState} from "react";
import {BarChart3, ExternalLink, RefreshCw, SlidersHorizontal} from "lucide-react";
import {listLlmModels} from "../../api/system";
import type {LlmModel} from "../../types";
import {desktopFloatingAvailable,openFloatingSurface} from "../voice/floatingSurface";
import {useMonitorStore} from "./monitorStore";
import {clock} from "./performance";
import {DailyBars,ModelRing} from "./UsageCharts";
import {useUsageRefresh} from "./MonitorDataHost";
export {UsageSummary, type MonitorProjection} from "./MonitorDataHost";

export default function TokenUsagePanel() {
  useUsageRefresh(true);
  const {report,from,to,days,modelId,error,busy,refreshedAt,refresh,setFilter,selectRange}=useMonitorStore();
  const [models,setModels]=useState<LlmModel[]>([]);
  const [modelError,failModels]=useState(false);
  const [filters,open]=useState(false);
  const [problem,setProblem]=useState("");
  const [version,repeat]=useState(0);
  useEffect(()=>{
    let active=true;
    void listLlmModels().then(data=>{if(active){setModels(data??[]);failModels(!data);}});
    return ()=>{active=false;};
  },[version]);
  const unknown=report && !report.known_usage_count && (report.unknown_usage_count>0 || report.pending_attempt_count>0);
  const label=models.find(m=>m.id===modelId)?.label || (modelId?"已选模型":"全部模型");
  return <section className="md-panel md-usage" aria-label="Token 用量监控">
    <header className="md-panel-head">
      <h2><BarChart3 size={18}/>Token 用量</h2>
      <div className="md-actions">
        <div className="md-switch" role="group" aria-label="用量时段">
          {[1,7,30].map(count=><button key={count} type="button" aria-pressed={days===count}
            onClick={()=>selectRange(count)}>{count===1?"今天":"近 "+count+" 天"}</button>)}
        </div>
        <button className="md-control" type="button" aria-expanded={filters} aria-controls="md-filters" onClick={()=>open(!filters)}>
          <SlidersHorizontal size={15}/>筛选</button>
        {desktopFloatingAvailable() && <button type="button" className="md-control" aria-label="桌面监控浮窗" onClick={()=>{
          setProblem("");void openFloatingSurface("monitor").catch(e=>setProblem(String(e)));
        }}><ExternalLink size={15}/>浮窗</button>}
        <button type="button" className="md-icon" disabled={busy} aria-label="刷新用量" title="刷新用量" onClick={()=>void refresh()}><RefreshCw size={15}/></button>
      </div>
    </header>
    <div id="md-filters" className="md-filters" hidden={!filters}>
      <label>开始日期<input aria-label="用量开始日期" type="date" value={from} onChange={e=>setFilter("from",e.target.value)}/></label>
      <label>结束日期<input aria-label="用量结束日期" type="date" value={to} onChange={e=>setFilter("to",e.target.value)}/></label>
      <label>模型<select aria-label="筛选用量模型" value={modelId} onChange={e=>setFilter("modelId",e.target.value)}>
        <option value="">全部模型</option>{models.map(model=><option key={model.id} value={model.id}>{model.label}</option>)}
      </select></label>
      {modelError && <button type="button" className="md-link" onClick={()=>repeat(v=>v+1)}>重新读取模型</button>}
    </div>
    {problem && <p role="alert" className="md-alert">监控浮窗无法打开 · {problem}</p>}
    {error && <p role="alert" className="md-alert">{error}{report && " 保留上次统计。"}<button type="button" onClick={()=>void refresh()}>重试</button></p>}
    {report ? <>
      <div className="md-usage-body">
        <div className="md-consumption">
          <div className="md-amount"><strong>{unknown?"—":report.total_tokens.toLocaleString()}</strong>
            <span>已报告 Token</span><span>{report.known_usage_count} 次已报告</span>
            {report.unknown_usage_count>0 && <span>未知用量 {report.unknown_usage_count} 次</span>}
            {report.failed_attempt_count>0 && <span className="md-trouble">失败 {report.failed_attempt_count} 次</span>}
            {report.pending_attempt_count>0 && <span>进行中 {report.pending_attempt_count} 次</span>}
          </div>
          {report.days.length>0 ? <DailyBars report={report} from={from} to={to}/> :
            <p className="md-quiet">{unknown?"有调用尚未报告 Token 数量。":"该时段暂无已报告的用量。"}</p>}
        </div>
        {report.total_tokens>0 && <ModelRing report={report}/>}
      </div>
      <footer className="md-between md-subtle">
        <span>{label} · {from} 至 {to}</span>
        {refreshedAt && <span>更新于 {clock(refreshedAt)}</span>}
      </footer>
      {report.models.length>0 && <details className="md-ledger">
        <summary>按模型查看明细</summary>
        <div className="md-table"><table>
          <thead><tr>{["模型","输入","输出","总量","未知","失败"].map(label=><th key={label}>{label}</th>)}</tr></thead>
          <tbody>{report.models.map(m=><tr key={[m.provider,m.model_id,m.model].join("/")}>
            <td>{m.model}<small>{m.provider}</small></td>
            {[m.prompt_tokens,m.completion_tokens,m.total_tokens,m.unknown_usage_count,m.failed_attempt_count].map((n,i)=>
              <td key={i}>{i<3&&!m.known_usage_count?"—":n.toLocaleString()}</td>)}
          </tr>)}</tbody>
        </table></div>
        <p className="md-subtle">按本地日期统计。总量只汇总厂商报告的 Token，未知用量单独计数。</p>
      </details>}
    </> : busy && <p className="md-quiet" role="status">正在读取用量…</p>}
  </section>;
}
