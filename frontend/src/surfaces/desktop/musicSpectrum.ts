import type {MusicPreference} from "./musicLibrary";

export type MusicGraph={context:AudioContext;source:MediaElementAudioSourceNode;analyser:AnalyserNode;gain:GainNode};
export function createMusicGraph(audio:HTMLAudioElement,volume:number):MusicGraph{
  const context=new AudioContext();
  try{
    const analyser=context.createAnalyser();
    analyser.fftSize=2048;
    analyser.smoothingTimeConstant=.72;
    analyser.minDecibels=-85;
    analyser.maxDecibels=-16;
    const gain=context.createGain();
    gain.gain.value=volume;
    const source=context.createMediaElementSource(audio);
    source.connect(analyser).connect(gain).connect(context.destination);
    audio.volume=1;
    return {context,source,analyser,gain};
  }catch(reason){void context.close().catch(()=>{});throw reason;}
}
export function disposeMusicGraph(graph:MusicGraph){
  graph.source.disconnect();
  graph.analyser.disconnect();
  graph.gain.disconnect();
  void graph.context.close().catch(()=>{});
}

export function sampleEnergy(samples:Float32Array){
  let sum=0;
  for(const value of samples)sum+=value*value;
  const rms=Math.sqrt(sum/samples.length)||0;
  return Math.min(1,Math.sqrt(rms)*1.55);
}

// The width sets the number of columns. Logarithmic bands give bass and
// midrange more room than a linear mapping over the full sample rate.
export function spectrumEdges(count:number,fftSize:number,sampleRate:number){
  const bin=sampleRate/fftSize;
  const high=Math.min(16_000,sampleRate/2);
  return Array.from({length:count+1},(_,i)=>Math.max(1,Math.min(fftSize/2,Math.round(40*(high/40)**(i/count)/bin))));
}
export function bandPeak(bins:Uint8Array,start:number,end:number){
  let peak=0;
  for(let i=start;i<Math.max(end,start+1)&&i<bins.length;i++)peak=Math.max(peak,bins[i]);
  return peak/255;
}

interface PainterOptions{
  canvas:HTMLCanvasElement;
  graph:MusicGraph;
  view:MusicPreference["view"];
  motion:boolean;
  lowMemory:boolean;
  onSilence:(silent:boolean)=>void;
}
export function startMusicSpectrum({canvas,graph,view,motion,lowMemory,onSilence}:PainterOptions){
  const ctx=canvas.getContext("2d");
  if(!ctx)throw new Error("当前设备无法显示波形");
  const board=canvas.closest(".dw-workbench");
  const analyser=graph.analyser;
  const samples=new Float32Array(analyser.fftSize);
  const bins=new Uint8Array(analyser.frequencyBinCount);
  let width=0,height=0,columns=0,edges:number[]=[];
  let gradient:CanvasGradient;
  let timer=0,lastExport=-Infinity,quietSince=0;
  let target:HTMLElement|null=null;
  const reduced=window.matchMedia("(prefers-reduced-motion: reduce)");
  function releaseWall(){
    target?.style.removeProperty("--music-energy");
    target=null;
  }
  function resize(){
    const rect=canvas.getBoundingClientRect();
    const ratio=Math.min(window.devicePixelRatio||1,lowMemory?1:2);
    width=Math.round(rect.width);
    height=Math.round(rect.height);
    canvas.width=Math.round(width*ratio);
    canvas.height=Math.round(height*ratio);
    ctx!.setTransform(ratio,0,0,ratio,0,0);
    columns=Math.max(12,Math.min(92,Math.floor(width/6)));
    edges=spectrumEdges(columns,analyser.fftSize,graph.context.sampleRate);
    gradient=ctx!.createLinearGradient(0,0,width,0);
    gradient.addColorStop(0,"#62dbc8");
    gradient.addColorStop(.24,"#86eeff");
    gradient.addColorStop(.54,"#8aabff");
    gradient.addColorStop(.78,"#ce9aff");
    gradient.addColorStop(1,"#ffa2cf");
  }
  function frame(){
    if(document.hidden)return;
    const moving=motion&&!reduced.matches&&!lowMemory;
    const now=performance.now();
    analyser.getFloatTimeDomainData(samples);
    const energy=sampleEnergy(samples);
    if(energy<.02){
      quietSince ||= now;
      if(now-quietSince>1000)onSilence(true);
    }else if(quietSince){quietSince=0;onSilence(false);}
    if(!moving)releaseWall();
    else if(now-lastExport>=90){
      lastExport=now;
      const wall=board?.querySelector<HTMLElement>(".dw-motion-wall")??null;
      if(wall!==target){releaseWall();target=wall;}
      target?.style.setProperty("--music-energy",energy.toFixed(2));
    }
    if(width&&height){
      ctx!.clearRect(0,0,width,height);
      const mid=height/2;
      if(view==="bars"){
        analyser.getByteFrequencyData(bins);
        const step=width/columns;
        const bar=step*.61;
        ctx!.fillStyle=gradient;
        ctx!.beginPath();
        for(let i=0;i<columns;i++){
          const peak=bandPeak(bins,edges[i],edges[i+1]);
          const span=Math.max(2,peak*peak*.92*height);
          ctx!.roundRect((i+.195)*step,mid-span/2,bar,span,bar/2);
        }
        ctx!.fill();
      }else{
        ctx!.strokeStyle=gradient;
        ctx!.lineJoin="round";
        ctx!.lineWidth=2;
        ctx!.beginPath();
        // Roughly 17ms, independent of the display width.
        const end=Math.min(samples.length,graph.context.sampleRate/60);
        for(let x=0;x<width;x++){
          const sample=samples[Math.floor(x*end/width)];
          const y=mid+Math.max(-1,Math.min(1,sample*1.7))*mid*.94;
          if(x===0)ctx!.moveTo(0,y);else ctx!.lineTo(x,y);
        }
        ctx!.stroke();
      }
    }
    timer=window.setTimeout(frame,!width||!height?165:moving?33:250);
  }
  function visibility(){
    clearTimeout(timer);
    if(document.hidden)releaseWall();
    else frame();
  }
  resize();
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  document.addEventListener("visibilitychange",visibility);
  frame();
  return ()=>{
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange",visibility);
    releaseWall();
  };
}
