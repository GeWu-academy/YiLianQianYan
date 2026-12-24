import {useState,type ReactNode} from "react";
import {ChevronRight, Cpu, HardDrive, MemoryStick, Monitor, Server} from "lucide-react";
import {Modal} from "../../components/ui";
import {capacity,formatUptime,pct,storageSummary,type Sample,type SystemData} from "./performance";

function Metric({name,icon,detail,value,color}:{name:string;icon:ReactNode;detail:string;value?:number|null;color:string}) {
  return <article className="md-panel md-metric" style={{"--md-signal":color} as React.CSSProperties}>
    <div><h2>{icon}{name}</h2><strong>{pct(value)}</strong><p>{detail}</p></div>
    <svg viewBox="0 0 80 80" className="md-ring" aria-hidden="true">
      <circle cx="40" cy="40" r="34" stroke="var(--md-track)"/>
      {value!=null && <circle cx="40" cy="40" r="34" transform="rotate(-90 40 40)" pathLength="100"
        stroke="currentColor" strokeDasharray="100" strokeDashoffset={100-value} strokeLinecap="round"/>}
    </svg>
  </article>;
}

export function ResourceCards({data,sample}:{data:SystemData|null;sample?:Sample}){
  const storage = data && storageSummary(data.disks);
  return <>
    <Metric name="CPU 使用率" icon={<Cpu/>} color="var(--md-cpu)" value={sample?.cpu_pct}
      detail={sample?.per_core.length ? sample.per_core.length+" 个逻辑处理器" : "等待处理器数据"}/>
    <Metric name="内存使用率" icon={<MemoryStick/>} color="var(--md-ram)" value={sample?.memory_pct}
      detail={sample ? sample.used_gb+" / "+sample.total_gb+" GiB" : "等待内存数据"}/>
    <Metric name="磁盘占用" icon={<HardDrive/>} color="var(--md-disk)" value={storage?.percent}
      detail={storage ? capacity(storage.used)+" / "+capacity(storage.capacity) : "暂无磁盘数据"}/>
  </>;
}

export function HardwarePanel({data,sample}:{data:SystemData|null;sample?:Sample}){
  const [details,setDetails]=useState(false);
  const [core,selectCore]=useState<number>();
  const cores = sample?.per_core??[];
  const disks = data?.disks??[];
  const gpus = data?.gpu.filter(row=>row.name && row.name!=="GPU info unavailable")??[];
  const busiest = cores.indexOf(Math.max(...cores));
  const selected = core!==undefined&&core<cores.length ? core : busiest;
  const listed = disks.slice().sort((a,b)=>Number(b.usage_pct)-Number(a.usage_pct));
  return <section className="md-panel md-machine" aria-label="设备负载">
    <header className="md-panel-head">
      <h2><Server size={17}/>设备负载</h2>
      <button className="md-link" type="button" disabled={!data} onClick={()=>setDetails(true)}>设备详情<ChevronRight size={15}/></button>
    </header>
    <div className="md-core-area">
      <div className="md-between"><span>逻辑处理器</span>
        {selected>=0 && <span className="md-subtle">{core===undefined?"最高 ":""}#{selected+1} · {pct(cores[selected])}</span>}
      </div>
      {cores.length ? <div className="md-cores" role="group" aria-label="逐核使用率" onPointerLeave={()=>selectCore(undefined)}>
        {cores.map((value,i)=><button type="button" key={i} aria-label={"逻辑处理器 "+(i+1)+" 使用率 "+pct(value)}
          aria-pressed={selected===i} onFocus={()=>selectCore(i)} onBlur={()=>selectCore(undefined)}
          onPointerEnter={()=>selectCore(i)} onClick={()=>selectCore(i)}>
          <span style={{height:Math.min(100,value)+"%"}}/>{i+1}
        </button>)}
      </div> : <p className="md-subtle">暂无处理器样本</p>}
    </div>
    <div className="md-disk-preview">
      {listed.slice(0,2).map(d=><div className="md-volume" key={d.mount+d.name}>
        <div className="md-between"><b><HardDrive size={14}/>{d.mount.replace(/\\$/,"")}</b><span>{d.available_gb} GiB 可用 · {d.usage_pct}% 已用</span></div>
        <div className="md-track"><span data-full={Number(d.usage_pct)>=90} style={{width:d.usage_pct+"%"}}/></div>
      </div>)}
      {!listed.length && <p className="md-subtle">暂无磁盘数据</p>}
      {listed.length>2&&<button type="button" className="md-link" onClick={()=>setDetails(true)}>查看全部 {listed.length} 个卷</button>}
    </div>
    <footer className="md-between md-subtle"><span>系统进程 {data?.process_count?.toLocaleString()??"—"}</span>
      <span>已运行 {data?formatUptime(data.uptime_secs):"—"}</span></footer>
    <Modal open={details} title="设备资源与运行详情" onClose={()=>setDetails(false)} className="md-device-dialog">
      {data && <div className="md-hardware">
        <h3><Cpu size={17}/>本机信息</h3>
        <dl>{[["主机", data.hostname],["操作系统",data.os],["内核",data.kernel],["处理器",data.cpu.name],
          ["逻辑处理器",String(data.cpu.per_core.length)],["物理内存",data.memory.total_gb+" GiB"],
          ["交换空间",data.memory.swap_used_gb+" / "+data.memory.swap_total_gb+" GiB"],
          ["运行时间",formatUptime(data.uptime_secs)]].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value||"—"}</dd></div>)}</dl>
        <h3><HardDrive size={17}/>磁盘与容量</h3>
        {disks.map(d=><p key={d.mount+d.name}>{d.mount} {d.name}　已用 {d.used_gb} / {d.total_gb} GiB · 可用 {d.available_gb} GiB</p>)}
        {!disks.length && <p>暂无磁盘数据</p>}
        <h3><Monitor size={17}/>显卡与显示</h3>
        {gpus.map((gpu,i)=><p key={i}><strong>{gpu.name}</strong><br/>报告显存 {gpu.vram_gb} GiB · 驱动 {gpu.driver||"—"} · {gpu.resolution==="0x0"?"分辨率未知":gpu.resolution}</p>)}
        {!gpus.length && <p>当前设备没有返回显卡信息。</p>}
      </div>}
    </Modal>
  </section>;
}
