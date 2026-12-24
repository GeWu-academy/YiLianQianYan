import {useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent} from "react";
import {Activity, Pause, Play} from "lucide-react";
import {chartWindow,clock,pct,splitSeries,windows,type Metric,type Sample} from "./performance";

const series = [{key:"cpu_pct",name:"CPU",color:"var(--md-cpu)"},{key:"memory_pct",name:"内存",color:"var(--md-ram)"}] as const;
const summary=(sample:Sample)=>clock(sample.at)+"，CPU "+pct(sample.cpu_pct)+"，内存 "+pct(sample.memory_pct);
interface Props {
  samples: Sample[];
  paused:boolean;
  offline:boolean;
  pause:(value:boolean)=>void;
}
export default function LiveChart({samples,paused,offline,pause}:Props) {
  const id=useId().replace(/:/g,"");
  const [minutes,range]=useState(1);
  const [at,inspect]=useState<number>();
  const [only,filter]=useState<Metric>();
  const {start,end,visible}=chartWindow(samples,minutes);
  const selected=visible.findIndex(s=>s.at===at);
  const last=visible[visible.length-1];
  const focus=visible[selected] ?? last;
  const svg=useRef<SVGSVGElement>(null);
  const prior=useRef({start,end,minutes});
  useLayoutEffect(()=>{
    const previous=prior.current;
    prior.current={start,end,minutes};
    const span=previous.end-previous.start;
    const advance=end-previous.end;
    if (!svg.current || paused || previous.minutes!==minutes || span<6000 || advance<=0 ||
      advance>3600 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Reproject the new points to the old time window, then slide to the new bounds.
    const shift=100*(start-previous.start)/span;
    const zoom=(end-start)/span;
    const animation=svg.current.animate([
      {transform:"translateX("+shift+"%) scaleX("+zoom+")"},
      {transform:"none"},
    ],{duration:480,easing:"cubic-bezier(.25,.65,.35,1)"});
    return ()=>animation.cancel();
  },[start,end,minutes,paused]);
  const x=(s:Sample)=>100*(s.at-start)/(end-start||1);
  function move(e:PointerEvent<HTMLDivElement>){
    if(!last||e.pointerType==="touch"&&e.type==="pointermove") return;
    const rect=e.currentTarget.getBoundingClientRect();
    const time = start+(end-start)*(e.clientX-rect.left)/rect.width;
    const nearest = visible.reduce((best,s)=>Math.abs(s.at-time)<Math.abs(best.at-time)?s:best);
    inspect(nearest.at);
  }
  function keydown(e:KeyboardEvent<HTMLDivElement>){
    if(!last || !["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
    e.preventDefault();
    const pos=selected<0?visible.length-1:selected;
    const next=e.key==="Home"?0:e.key==="End"?visible.length-1:pos+(e.key==="ArrowRight"?1:-1);
    inspect(visible[Math.min(Math.max(next,0),visible.length-1)].at);
  }
  const ticks = visible.length<2 ? [] : Array.from({length:Math.min(visible.length,5)},(_,i)=>i/(Math.min(visible.length,5)-1));
  return <section className="md-panel md-live" aria-label="资源趋势">
    <header className="md-panel-head">
      <h2><Activity size={18}/>资源趋势</h2>
      <div className="md-actions">
        <div className="md-switch" role="group" aria-label="趋势时长">
          {windows.map(m=><button type="button" key={m} aria-pressed={minutes===m} onClick={()=>{range(m);inspect(undefined);}}>{m} 分钟</button>)}
        </div>
        <button className="md-icon" type="button" onClick={()=>pause(!paused)}
          title={paused?"继续采样":"暂停 CPU、内存和任务采样"} aria-label={paused?"继续采样":"暂停采样"}>
          {paused?<Play size={16}/>:<Pause size={16}/>}
        </button>
      </div>
    </header>
    <div className="md-legend">
      {series.map(s=><button type="button" key={s.key} aria-pressed={!only || only===s.key}
        title={only?"显示两项指标":"单独查看"+s.name} onClick={()=>filter(current=>current ? undefined : s.key)}>
        <i style={{background:s.color}}/>{s.name}<b>{pct(focus?.[s.key])}</b>
      </button>)}
      <small>{paused?"采样已暂停":offline?"等待恢复":visible.length<2?"正在积累样本":"每 2 秒采样"}</small>
    </div>
    <div className="md-plot" data-live={!paused&&!offline}>
      {[100,75,50,25,0].map(level=><div key={level} className="md-gridline" style={{top:100-level+"%"}}><span>{level}%</span></div>)}
      {last ? <div className="md-cursor" data-inspect={selected>=0} role="slider" aria-label="查看采样值" tabIndex={0} aria-valuemin={1}
        aria-valuemax={visible.length} aria-valuenow={selected<0?visible.length:selected+1} aria-valuetext={summary(focus)}
        onPointerDown={move} onPointerMove={move} onPointerLeave={()=>inspect(undefined)} onKeyDown={keydown}
        onFocus={()=>inspect(last.at)} onBlur={()=>inspect(undefined)}>
        <div className="md-lines"><svg ref={svg} viewBox="0 0 800 200" aria-hidden="true" preserveAspectRatio="none">
          <defs>{series.map(s=><linearGradient key={s.key} id={id+s.key} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={s.color} stopOpacity=".24"/><stop offset="100%" stopColor={s.color} stopOpacity=".015"/>
          </linearGradient>)}</defs>
          {series.map(s=><g key={s.key} opacity={only && only!==s.key?0:1}>
            {splitSeries(visible,s.key).map(segment=>{
              const points=segment.map(p=>[x(p)*8,200-p[s.key]!*2]);
              const first=points[0], tail=points[points.length-1];
              const line="M"+points.map(([px,py])=>px+","+py).join(" L");
              return <g key={segment[0].at}>
                <path d={line+" V200 H"+first[0]+" Z"} fill={"url(#"+id+s.key+")"}/>
                <path d={line+(points.length===1?" h0.1":"")} fill="none" stroke={s.color} strokeWidth="2.4"
                  strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
                {points.length===1&&<circle cx={tail[0]} cy={tail[1]} r={2.5} fill={s.color}/>}
              </g>;
            })}
          </g>)}
        </svg></div>
        {series.map(s=>(!only||only===s.key)&&focus[s.key]!=null&&<i key={s.key} className="md-point"
          style={{left:x(focus)+"%",top:(100-focus[s.key]!)+"%",color:s.color}}/>)}
        {selected>=0 && <div className="md-cross" style={{left:x(focus)+"%"}}>
          <div className="md-tip" data-side={x(focus)>52?"left":"right"}>
            <strong>{clock(focus.at)}</strong>
            {series.map(s=><span key={s.key}><i style={{background:s.color}}/>{s.name}<b>{pct(focus[s.key])}</b></span>)}
          </div>
        </div>}
      </div> : <p className="md-plot-empty">{offline?"暂时无法获取采样":paused?"已暂停采样":"正在获取首个样本…"}</p>}
      {ticks.map((t,i)=><span className="md-tick" key={i} style={{left:t*100+"%",transform:"translateX(-"+t*100+"%)"}}>{clock(start+(end-start)*t)}</span>)}
    </div>
  </section>;
}
