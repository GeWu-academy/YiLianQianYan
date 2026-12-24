import {useEffect,useRef,useState,type CSSProperties} from "react";
import {AudioLines,BarChart2,ListMusic,Music2,Pause,Play,Plus,Repeat,Repeat1,SkipBack,SkipForward,Trash2,Volume1,Volume2,VolumeX,X} from "lucide-react";
import {displayTime,musicOwner} from "./musicLibrary";
import {startMusicSpectrum} from "./musicSpectrum";
import {useMusicPlayer} from "./useMusicPlayer";
import "./musicVisualizer.css";

interface Props {scope:string;pageId:string;visible:boolean;motion:boolean;lowMemory:boolean}
export default function MusicVisualizer(props:Props){
  const owner=musicOwner(props.scope,props.pageId);
  return <Player key={owner} {...props} owner={owner}/>;
}

const loopLabels={sequence:"顺序播放",all:"列表循环",one:"单曲循环"};
function sliderStyle(value:number,max:number) {
  return {"--mv-level":(max>0?100*value/max:0)+"%"} as CSSProperties;
}

function Player({owner,visible,motion,lowMemory}:Props&{owner:string}){
  const player=useMusicPlayer(owner);
  const {playing,waiting,busy,tracks,index,track,duration,seconds,view,loop,volume,notice,failure,silent,unavailable}=player;
  const [playlist,showList]=useState(false);
  const picker=useRef<HTMLInputElement>(null);
  const queue=useRef<HTMLButtonElement>(null);
  const graph=useRef<HTMLCanvasElement>(null);
  const [paintError,setPaintError]=useState(false);
  const beforeMute=useRef(volume||.65);
  const count=tracks.length;
  const title=track?.name.replace(/\.[^.]+$/,"")||track?.name;
  const bars=view==="bars";
  const listing=playlist&&count>0;
  const toggleLabel=bars?"显示波形":"显示频谱";
  const PlayIcon=playing?Pause:Play;
  const Level=volume===0?VolumeX:volume<.5?Volume1:Volume2;
  const status=failure||(waiting?"正在缓冲":unavailable||paintError?"设备暂不支持可视化，仍可播放":playing?(silent?"当前片段无声":volume===0?"已静音":"正在播放"):seconds>0?"已暂停":"等待播放");
  const visual=player.graph.current;
  const setSilent=player.setSilent;
  useEffect(()=>{
    if(!visible||!playing||!visual||!graph.current)return;
    try{
      const stop=startMusicSpectrum({canvas:graph.current,graph:visual,view,motion,lowMemory,onSilence:setSilent});
      setPaintError(false);
      return stop;
    }catch{setPaintError(true);}
  },[visible,playing,visual,view,motion,lowMemory,setSilent]);
  useEffect(()=>{if(!count)showList(false);},[count]);
  function pick(){
    const input=picker.current;
    if(!input||busy)return;
    try{
      if(input.showPicker)input.showPicker();
      else input.click();
    }catch{player.setNotice("未能打开文件选择器，请稍后重试");}
  }
  function closeList(){showList(false);queue.current?.focus();}
  return <section className="mv-player" aria-label="桌面音乐" data-playing={playing} data-view={view}
    data-motion={motion&&visible&&!lowMemory} data-empty={!track}
    onPointerDown={event=>event.stopPropagation()}
    onKeyDown={event=>{
      if(listing&&event.key==="Escape"){event.stopPropagation();event.preventDefault();closeList();}
    }}>
    <audio ref={player.audio} preload="metadata" {...player.events}/>
    <input hidden ref={picker} type="file" multiple accept="audio/*,.flac,.ogg,.opus,.m4a,.wav,.mp3,.aac" aria-label="选择本地音乐文件"
      onChange={event=>{const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value="";void player.add(files);}}/>
    <div className="mv-body">
      <div className="mv-head">
        <div className="mv-disc" aria-hidden="true"/>
        <div className="mv-copy">
          <strong title={track?.name}>{title??"桌面音乐"}</strong>
          <span role="status">{track?status+" · "+(index+1)+" / "+count:busy?"正在读取本机曲库":"本地播放 · "+(bars?"频谱":"波形")}</span>
        </div>
        <button type="button" aria-label={toggleLabel} title={toggleLabel} onClick={player.changeView}>
          {bars?<AudioLines/>:<BarChart2/>}
        </button>
        <button type="button" ref={queue} aria-label="播放列表" title="播放列表" aria-pressed={listing} disabled={!count} onClick={()=>showList(!listing)}><ListMusic/></button>
        {track&&<button type="button" aria-label="添加本地音乐" title="添加并在本机保留音乐副本" disabled={busy} onClick={pick}><Plus/></button>}
      </div>
      {notice&&<button type="button" className="mv-notice" title="关闭提示" onClick={()=>player.setNotice("")}>
        <span role="alert">{notice}</span><X/>
      </button>}
      <div className="mv-stage" onWheel={e=>e.stopPropagation()}>
        <canvas ref={graph} hidden={!track||listing||!!failure||!playing||unavailable||paintError} aria-hidden="true"/>
        {!track?<div className="mv-empty">
          <button type="button" aria-label="添加本地音乐" className="mv-pick" disabled={busy} onClick={pick}><Music2/>选择本地音乐</button>
          <p>支持多选，音乐副本仅保存在本机</p>
        </div>:listing?<ul className="mv-list" aria-label="本机曲目">
          {tracks.map((t,i)=><li key={t.id} aria-current={i===index?"true":undefined}>
            <button type="button" aria-label={"播放 "+t.name} title={t.name} onClick={()=>{player.choose(i,true);closeList();}}>
              <span>{i===index&&playing?<AudioLines/>:String(i+1).padStart(2,"0")}</span><b>{t.name}</b>
            </button>
            <button type="button" aria-label={"移除 "+t.name} title="仅移除本机曲库中的副本" disabled={busy} onClick={()=>void player.remove(t)}><Trash2/></button>
          </li>)}
        </ul>:failure?<p className="mv-warning" role="alert">{failure}</p>:
          (!playing||unavailable||paintError)&&<div className="mv-idle" aria-hidden="true"><i/><Music2/><i/></div>}
      </div>
      {track&&<>
        <div className="mv-timeline">
          <time>{displayTime(seconds)}</time>
          <input type="range" aria-label="播放进度" min="0" max={duration} step=".1" value={Math.min(seconds,duration)} disabled={!duration}
            aria-valuetext={displayTime(seconds)+" / "+displayTime(duration)} style={sliderStyle(seconds,duration)}
            onChange={event=>player.seek(event.target.valueAsNumber)}/>
          <time>{displayTime(duration)}</time>
        </div>
        <div className="mv-controls">
          <button type="button" className="mv-loop" aria-label={"播放模式 · "+loopLabels[loop]} title={loopLabels[loop]+"，点击切换"} data-active={loop!=="sequence"} onClick={player.changeLoop}>
            {loop==="one"?<Repeat1/>:<Repeat/>}<small>{loopLabels[loop]}</small>
          </button>
          <div className="mv-transport">
            <button type="button" aria-label="上一首" title="上一首" disabled={count<2} onClick={()=>player.choose((index+count-1)%count)}><SkipBack/></button>
            <button type="button" className="mv-play" aria-label={playing?"暂停音乐":"播放音乐"} onClick={player.toggle}><PlayIcon fill="currentColor"/></button>
            <button type="button" aria-label="下一首" title="下一首" disabled={count<2} onClick={()=>player.choose((index+1)%count)}><SkipForward/></button>
          </div>
          <div className="mv-volume">
            <button type="button" aria-label={volume?"静音":"取消静音"} title={volume?"静音":"取消静音"} onClick={()=>{
              if(volume)beforeMute.current=volume;
              player.changeVolume(volume?0:beforeMute.current);
            }}><Level/></button>
            <input type="range" aria-label="音乐音量" min="0" max="1" step=".01" value={volume} aria-valuetext={Math.round(volume*100)+"%"}
              style={sliderStyle(volume,1)} onChange={event=>player.changeVolume(event.target.valueAsNumber)}/>
          </div>
        </div>
      </>}
    </div>
  </section>;
}
