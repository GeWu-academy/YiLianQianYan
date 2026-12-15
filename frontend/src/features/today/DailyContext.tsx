import {useEffect,useRef,useState} from "react";
import {CloudSun,CloudRain,CloudSnow,Cloud,Sun,RefreshCw,ChevronRight,HeartPulse,MapPin,GlassWater,Footprints,Moon} from "lucide-react";
import {Button,Modal} from "../../components/ui";
import {cities,weather,weatherLabel,emptyHealth,healthKey,readLocal,type City,type Forecast,type Health} from "./weatherData";
import "./dailyContext.css";

const placeKey="yilian.today.weather.city";
const cacheKey="yilian.today.weather.cache";
const interval=30*60*1000;
function Weather(){
  const [city,select]=useState(()=>readLocal<City|null>(placeKey,null));
  const [data,set]=useState(()=>city?readLocal<Forecast|null>(cacheKey,null):null);
  const [pending,wait]=useState(false),[failed,fail]=useState(false);
  const [open,toggle]=useState(false),[query,input]=useState("");
  const [results,list]=useState<City[]>(),[searching,search]=useState(false),[error,report]=useState("");
  const [revision,reload]=useState(0);
  const request=useRef<AbortController>();
  useEffect(()=>{
    if(!city)return;
    let active=true,loading=false;
    let controller:AbortController|undefined;
    let updated=readLocal<Forecast|null>(cacheKey,null)?.at??0;
    const refresh=async()=>{
      if(loading || Date.now()-updated<interval)return;
      updated=Date.now();loading=true;wait(true);
      const current=new AbortController();controller=current;
      const timeout=window.setTimeout(()=>current.abort(),12000);
      try{
        const value=await weather(city,current.signal);
        if(active){set(value);fail(false);localStorage.setItem(cacheKey,JSON.stringify(value));}
      }catch{if(active)fail(true);}
      finally{clearTimeout(timeout);loading=false;if(active)wait(false);}
    };
    void refresh();
    const tick=window.setInterval(()=>{if(!document.hidden)void refresh()},60000);
    return ()=>{active=false;clearInterval(tick);controller?.abort()};
  },[city,revision]);
  useEffect(()=>()=>request.current?.abort(),[]);
  const reset=()=>{request.current?.abort();request.current=undefined;search(false);input("");list(undefined);report("");toggle(false)};
  async function find(){
    if(!query.trim()||searching)return;
    const controller=new AbortController();request.current=controller;
    search(true);report("");list(undefined);
    const timer=window.setTimeout(()=>controller.abort(),12000);
    try{
      const found=await cities(query,controller.signal);
      if(!controller.signal.aborted)list(found);
    }catch{if(request.current===controller)report("城市查询失败，请检查网络后重试。")}
    finally{clearTimeout(timer);if(request.current===controller)search(false);}
  }
  function choose(value:City|null){
    if(value)localStorage.setItem(placeKey,JSON.stringify(value));else localStorage.removeItem(placeKey);
    localStorage.removeItem(cacheKey);set(null);select(value);reload(v=>v+1);wait(false);fail(false);reset();
  }
  const code=data?.code??2;
  const Icon=code===0?Sun:code>=71&&code<=77||code===85||code===86?CloudSnow:code>=51?CloudRain:code===3?Cloud:CloudSun;
  return <section className="td-pocket td-weather" aria-label="今日天气">
    <button className="td-pocket-main" onClick={()=>toggle(true)} aria-label={city?"更换天气城市":"设置天气城市"}>
      <span className="td-weather-art"><Icon size={31}/></span>
      <span className="td-pocket-copy">
        <small>{city?<><MapPin size={14}/>{city.name} · 天气</>:"今日天气"}</small>
        <strong>{data?data.temperature+"°  "+weatherLabel(code)+" · "+data.low+"° / "+data.high+"°":!city?"选择城市":failed&&!pending?"暂时无法获取天气":"正在更新天气…"}</strong>
        <span>{!city?"查看气温和降雨概率":data?
          (failed?"更新失败 · 上次数据 "+data.time.replace("T"," "):(data.rain===null?"":("降雨 "+data.rain+"% · "))+data.time.slice(11,16)+" 当地时间"):
          failed?"检查网络后重试":"Open-Meteo"}</span>
      </span>
      {!city&&<ChevronRight size={17}/>}
    </button>
    {city&&<button className="td-pocket-refresh" aria-label="刷新天气" title="刷新天气" disabled={pending} onClick={()=>{localStorage.removeItem(cacheKey);reload(v=>v+1)}}><RefreshCw size={17}/></button>}
    <Modal open={open} onClose={reset} title="天气城市" size="sm">
      <div className="td-daily-form">
        <form onSubmit={e=>{e.preventDefault();void find()}}>
          <input aria-label="城市名称" type="search" value={query} maxLength={60} disabled={searching} onChange={e=>{input(e.target.value);list(undefined)}} placeholder="输入城市，如 成都"/>
          <Button type="submit" disabled={!query.trim()||searching}>{searching?"查询中":"搜索"}</Button>
        </form>
        {results?.map((c,i)=><button className="td-city" key={i} onClick={()=>choose(c)}>{c.name}<small>{c.area}</small></button>)}
        {results?.length===0&&<p role="status">没有找到，试试去掉“市”或使用拼音。</p>}
        {error&&<p role="alert">{error}</p>}
        {city&&<Button variant="secondary" onClick={()=>choose(null)}>停止更新并清除城市</Button>}
        <p>天气数据由 Open-Meteo 提供。搜索时发送城市名，选择后仅使用城市中心坐标查询，不读取设备定位。</p>
      </div>
    </Modal>
  </section>
}

function HealthLog({date}:{date:string}){
  const key=healthKey(date);
  const [value,update]=useState(()=>readLocal(key,emptyHealth));
  const [open,toggle]=useState(false);
  const [draft,edit]=useState(value);
  function save(next:Health){
    localStorage.setItem(key,JSON.stringify(next));update(next);toggle(false);
  }
  useEffect(()=>{
    const sync=(e:StorageEvent)=>{if(e.key===key)update(readLocal(key,emptyHealth))};
    window.addEventListener("storage",sync);return ()=>window.removeEventListener("storage",sync);
  },[key]);
  return <section className="td-pocket td-health" aria-label="健康记录">
    <button className="td-pocket-main" aria-label="编辑健康记录" onClick={()=>{edit(value);toggle(true)}}>
      <span className="td-weather-art"><HeartPulse size={28}/></span>
      <span className="td-pocket-copy"><small>健康记录</small>
        <strong aria-live="polite">饮水 {value.water} ml · 活动 {value.breaks} 次</strong>
        <span>{value.sleep===null?"记录昨晚睡眠": "昨晚睡眠 "+value.sleep+" 小时"}</span>
      </span>
    </button>
    <div className="td-pocket-add">
      <button onClick={()=>save({...value,water:value.water+250})} aria-label="记录饮水 250 毫升"><GlassWater size={15}/>+250 ml</button>
      <button onClick={()=>save({...value,breaks:value.breaks+1})} aria-label="记录一次起身活动"><Footprints size={15}/>活动 +1</button>
    </div>
    <Modal open={open} title="健康记录" size="sm" onClose={()=>toggle(false)} footer={<>
      <Button variant="secondary" onClick={()=>toggle(false)}>取消</Button>
      <Button type="submit" form="td-health-log">保存</Button>
    </>}>
      <form className="td-daily-form" id="td-health-log" onSubmit={e=>{e.preventDefault();save(draft)}}>
        <label><GlassWater size={17}/>今日饮水（毫升）<input type="number" min="0" required value={draft.water} onChange={e=>edit({...draft,water:Number(e.target.value)})}/></label>
        <label><Footprints size={17}/>起身活动（次）<input type="number" min="0" required value={draft.breaks} onChange={e=>edit({...draft,breaks:Number(e.target.value)})}/></label>
        <label><Moon size={17}/>昨晚睡眠（小时）<input type="number" min="0" max="24" step="0.1" value={draft.sleep??""} placeholder="未记录" onChange={e=>edit({...draft,sleep:e.target.value===""?null:Number(e.target.value)})}/></label>
        <p>{date} · 仅保存在本机，可直接修改数字纠正记录。</p>
      </form>
    </Modal>
  </section>
}

export default function DailyContext({date}:{date:string}){
  return <div className="td-context"><Weather/><HealthLog key={date} date={date}/></div>
}
