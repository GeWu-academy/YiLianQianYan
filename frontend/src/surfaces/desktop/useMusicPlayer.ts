import {useEffect,useRef,useState} from "react";
import {
  addMusicTracks,nextTrack,prepareTracks,readMusicPreference,readMusicTracks,rememberMusic,removeMusicTrack,
  type MusicPreference,type MusicTrack
} from "./musicLibrary";
import {createMusicGraph,disposeMusicGraph,type MusicGraph} from "./musicSpectrum";

export function useMusicPlayer(owner:string){
  const audio=useRef<HTMLAudioElement>(null);
  const graph=useRef<MusicGraph|null>(null);
  const current=useRef<string>();
  const [prefs]=useState(()=>readMusicPreference(owner));
  const [tracks,setTracks]=useState<MusicTrack[]>([]);
  const [selected,setSelected]=useState("");
  const [busy,setBusy]=useState(true);
  const [playing,setPlaying]=useState(false);
  const [waiting,setWaiting]=useState(false);
  const [silent,setSilent]=useState(false);
  const [duration,setDuration]=useState(0);
  const [seconds,setSeconds]=useState(0);
  const [volume,setVolume]=useState(prefs.volume);
  const [view,setView]=useState(prefs.view);
  const [loop,setLoop]=useState(prefs.loop);
  const [notice,setNotice]=useState("");
  const [failure,setFailure]=useState("");
  const [unavailable,setUnavailable]=useState(false);
  const live=useRef(false);
  const index=tracks.findIndex(t=>t.id===selected);
  const track=tracks[index];

  function persist(change:Partial<MusicPreference>){
    Object.assign(prefs,change);
    rememberMusic(owner,prefs);
  }
  function checkpoint(el:HTMLAudioElement){
    if(!current.current || !el.readyState || el.src!==current.current)return;
    const seconds=el.ended?0:el.currentTime;
    persist({seconds});
  }
  function release(el:HTMLAudioElement){
    const url=current.current;
    current.current=undefined;
    el.pause();
    el.removeAttribute("src");
    el.load();
    if(url)URL.revokeObjectURL(url);
  }
  function play(){
    const el=audio.current;
    const url=current.current;
    if(!el||!url)return;
    setWaiting(true);setFailure("");
    if(!graph.current){
      try{graph.current=createMusicGraph(el,prefs.volume);}
      catch{el.volume=prefs.volume;setUnavailable(true);}
    }
    const context=graph.current?.context;
    void Promise.all([context?.resume(),el.play()]).catch(reason=>{
      if(current.current!==url||reason?.name==="AbortError")return;
      el.pause();setWaiting(false);setPlaying(false);
      setFailure(el.error?"无法读取音频，换一首或重新添加":"播放未启动，请重试");
    });
  }
  function load(item:MusicTrack|undefined,autoplay=false,resumeAt=0){
    const el=audio.current;
    if(!el)return;
    release(el);
    setSelected(item?.id??"");
    setDuration(0);setSeconds(resumeAt);
    setPlaying(false);setSilent(false);setFailure("");setWaiting(false);
    persist({selected:item?.id??"",seconds:resumeAt});
    if(!item)return;
    current.current=URL.createObjectURL(item.bytes);
    el.src=current.current;
    if(!graph.current)el.volume=prefs.volume;
    if(autoplay)play();
  }

  useEffect(()=>{
    const el=audio.current!;
    live.current=true;
    let closed=false;
    void readMusicTracks(owner).then(items=>{
      if(closed)return;
      setTracks(items);
      const previous=items.find(t=>t.id===prefs.selected);
      load(previous??items[0],false,previous?prefs.seconds:0);
    }).catch(()=>{if(!closed)setNotice("本机曲库暂不可读，可重新选择音乐");})
      .finally(()=>{if(!closed)setBusy(false);});
    const save=()=>checkpoint(el);
    window.addEventListener("pagehide",save);
    return ()=>{
      live.current=false;
      closed=true;
      window.removeEventListener("pagehide",save);
      checkpoint(el);
      release(el);
      if(graph.current){disposeMusicGraph(graph.current);graph.current=null;}
    };
  },[owner]);

  async function add(files:File[]){
    if(!files.length||busy)return;
    const {added,duplicate,invalid}=prepareTracks(owner,tracks,files);
    const warnings:string[]=[];
    if(duplicate)warnings.push("跳过 "+duplicate+" 首重复曲目");
    if(invalid)warnings.push("跳过 "+invalid+" 个空文件或非音频文件");
    if(added.length){
      setBusy(true);
      try{await addMusicTracks(added);}
      catch{warnings.push("本机保存失败，新增曲目仅本次可用");}
      if(!live.current)return;
      setTracks([...tracks,...added]);
      if(!track||failure)load(added[0]);
      setBusy(false);
    }
    setNotice(warnings.join("，"));
  }
  async function remove(item:MusicTrack){
    if(busy)return;
    setBusy(true);setNotice("");
    try{
      await removeMusicTrack(item);
      if(!live.current)return;
      const next=tracks.filter(t=>t.id!==item.id);
      setTracks(next);
      if(item.id===selected)load(next[Math.min(index,next.length-1)]);
    }catch{if(live.current)setNotice("移除失败，请稍后重试");}
    finally{if(live.current)setBusy(false);}
  }
  function choose(next:number,autoplay=playing){
    if(!tracks[next])return;
    if(next===index&&!failure){if(autoplay)play();return;}
    load(tracks[next],autoplay);
  }
  function toggle(){
    const el=audio.current;
    if(!el||!track)return;
    if(failure)load(track,true);
    else if(el.paused)play();
    else el.pause();
  }
  function seek(value:number){
    if(!audio.current||!duration)return;
    const target=Math.max(0,Math.min(value,duration));
    audio.current.currentTime=target;
    setSeconds(target);
    persist({seconds:target});
  }
  function changeVolume(value:number){
    const gain=graph.current?.gain;
    if(gain)gain.gain.value=value;
    else if(audio.current)audio.current.volume=value;
    setVolume(value);
    persist({volume:value});
  }
  function changeView(){
    const next=view==="bars"?"wave":"bars";
    setView(next);persist({view:next});
  }
  function changeLoop(){
    const next=loop==="sequence"?"all":loop==="all"?"one":"sequence";
    setLoop(next);persist({loop:next});
  }
  const events={
    onPlaying(){if(audio.current?.paused===false){setWaiting(false);setPlaying(true);}},
    onPause(){
      const el=audio.current;
      if(el?.paused){setPlaying(false);setWaiting(false);checkpoint(el);}
    },
    onWaiting(){if(audio.current?.paused===false)setWaiting(true);},
    onLoadedMetadata(){
      const el=audio.current;
      if(!el || !Number.isFinite(el.duration))return;
      setDuration(el.duration);
      if(prefs.seconds>0 && prefs.seconds<el.duration)el.currentTime=prefs.seconds;
    },
    onError(){
      if(current.current&&audio.current?.error){
        setWaiting(false);setPlaying(false);setFailure("无法读取音频，换一首或重新添加");
      }
    },
    onTimeUpdate(){
      const el=audio.current;
      if(!el?.readyState)return;
      setSeconds(el.currentTime);
      if(Math.abs(el.currentTime-prefs.seconds)>4)checkpoint(el);
    },
    onEnded(){
      const el=audio.current;
      if(!el?.ended)return;
      const next=nextTrack(index,tracks.length,loop);
      seek(0);
      if(next===null)setPlaying(false);
      else choose(next,true);
    }
  };
  return {tracks,index,track,busy,playing,waiting,duration,seconds,volume,view,loop,silent,notice,failure,unavailable,
    changeView,changeLoop,changeVolume,choose,toggle,seek,add,remove,setSilent,setNotice,events,audio,graph};
}
