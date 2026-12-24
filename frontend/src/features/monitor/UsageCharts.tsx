import {useState} from "react";
import type {LlmUsageReport} from "../../types";
import {distribution,usageSeries} from "./usageSeries";

const colors=["var(--md-cpu)","var(--md-ram)","var(--md-disk)","var(--md-warm)"];
const short=(date:string)=>date.slice(5).replace("-","/");
export function DailyBars({report,from,to}:{report:LlmUsageReport;from:string;to:string}){
  const [picked,inspect]=useState<string>();
  const series=usageSeries(report,from,to);
  const peak=Math.max(1,...series.map(d=>d.total));
  const focus=series.find(d=>d.date===picked);
  const sparse=series.length>8;
  return <div className="md-bars" aria-label="每日 Token 趋势">
    <div className="md-legend">
      <span><i style={{background:colors[0]}}/>输入 <b>{(focus?.input??report.prompt_tokens).toLocaleString()}</b></span>
      <span><i style={{background:colors[1]}}/>输出 <b>{(focus?.output??report.completion_tokens).toLocaleString()}</b></span>
      <small>{focus ? short(focus.date)+(focus.date!==focus.through?" – "+short(focus.through):"")+" · "+(focus.reported?focus.total.toLocaleString():"未报告") : series[0]?.date!==series[0]?.through?"分段统计":"按日统计"}</small>
    </div>
    <div className="md-bar-grid" data-sparse={sparse} onPointerLeave={()=>inspect(undefined)}>
      {series.map((day,i)=>{
        const label=day.date+(day.through!==day.date?" 至 "+day.through:"");
        return <button key={day.date} type="button" aria-label={label+(day.reported?"，输入 "+day.input+"，输出 "+day.output+"，合计 "+day.total:"，无已报告用量")}
          onPointerEnter={()=>inspect(day.date)} onFocus={()=>inspect(day.date)} onBlur={()=>inspect(undefined)}
          onClick={()=>inspect(day.date)} data-picked={picked===day.date}>
          <span className="md-stack" style={{height:(day.total/peak)*100+"%"}}>
            <span style={{flexGrow:day.output,background:colors[1]}}/>
            <span style={{flexGrow:day.input,background:colors[0]}}/>
          </span>
          {(!sparse || i===0 || i===series.length-1 || i===Math.floor(series.length/2)) &&
            <span className="md-axis">{short(i===series.length-1?day.through:day.date)}</span>}
        </button>;
      })}
    </div>
  </div>;
}

export function ModelRing({report}:{report:LlmUsageReport}){
  const groups=distribution(report);
  const [active,choose]=useState<number>();
  const selected=active===undefined?null:groups[active];
  let angle=0;
  const stops=groups.map(({percent},i)=>{
    const start=angle;angle+=percent;
    return colors[i]+" "+start+"% "+angle+"%";
  });
  const total=report.models.filter(row=>row.total_tokens>0).length;
  return <div className="md-distribution">
    <h3>模型用量占比</h3>
    {groups.length?<div className="md-models">
      <div aria-hidden="true" className="md-donut" style={{background:"conic-gradient("+stops.join(",")+")"}}>
        <div><b>{selected?selected.percent.toFixed(1)+"%":total}</b><span>{selected?"占比":"个模型"}</span></div>
      </div>
      <ul onPointerLeave={()=>choose(undefined)}>
        {groups.map((entry,i)=><li key={i}><button type="button" title={entry.name+" · "+entry.amount.toLocaleString()+" Token"}
          onFocus={()=>choose(i)} onBlur={()=>choose(undefined)} onPointerEnter={()=>choose(i)} onClick={()=>choose(i)}>
          <i style={{background:colors[i]}}/><span>{entry.name}</span><b>{entry.percent.toFixed(1)}%</b>
        </button></li>)}
      </ul>
    </div>:<p className="md-subtle">没有可计算占比的用量。</p>}
  </div>;
}
