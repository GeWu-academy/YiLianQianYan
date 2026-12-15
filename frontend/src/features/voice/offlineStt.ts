import type {Model} from "vosk-browser";

const base=new URL("/models/vosk-cn-small-0.22.tar.gz",location.href).href;
export const normalizeMandarin=(text:string)=>text.trim().replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g,"$1");

export async function localDictation(blob:Blob,signal:AbortSignal,step:(message:string)=>void):Promise<string>{
 if(blob.size>24*1024*1024)throw new Error("请使用小于 24 MB 的音频。");
 const context=new AudioContext();
 let decoded:AudioBuffer;
 try{decoded=await context.decodeAudioData(await blob.arrayBuffer())}
 catch{throw new Error("无法解码录音，请换用 WAV、MP3 或 WebM 文件。")}
 finally{await context.close()}
 if(decoded.duration>120.5)throw new Error("单次离线听写支持两分钟以内的音频。");
 const mixer=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000);
 const source=mixer.createBufferSource();
 source.buffer=decoded;source.connect(mixer.destination);source.start();
 const pcm=(await mixer.startRendering()).getChannelData(0);
 signal.throwIfAborted();
 step("正在加载离线中文模型…");
 const {Model:LocalModel}=await import("vosk-browser");
 signal.throwIfAborted();
 return new Promise<string>((resolve,reject)=>{
   let model:Model|undefined,ended=false;
   const finish=(value?:string,error?:Error)=>{
     if(ended)return;
     ended=true;clearTimeout(timer);signal.removeEventListener("abort",abort);model?.terminate();
     if(error)reject(error);else if(value)resolve(value);else reject(new Error("没有听清，请靠近麦克风再试一次。"));
   };
   const abort=()=>finish(undefined,new DOMException("已取消","AbortError"));
   const timer=setTimeout(()=>finish(undefined,new Error("离线识别超时，请尝试较短的录音。")),90000);
   signal.addEventListener("abort",abort,{once:true});
   const failed=()=>finish(undefined,new Error("无法启动本地语音模型，请检查安装文件。"));
   try{
    const engine=new LocalModel(base,-1);model=engine;
    engine.on("error",failed);
    engine.on("load",event=>{
     if(ended)return;
     if(event.event!=="load"||!event.result){failed();return;}
     step("正在本机识别…");
     try{
      const recognizer=new engine.KaldiRecognizer(16000);
      let offset=0,final=false;
      const words:string[]=[];
      function advance(){
        if(ended)return;
        if(offset<pcm.length){
          const end=Math.min(offset+8000,pcm.length);
          const chunk=pcm.slice(offset,end);offset=end;
          recognizer.acceptWaveformFloat(chunk,16000);
        }else if(!final){final=true;recognizer.retrieveFinalResult()}
        else finish(normalizeMandarin(words.join(" ")));
      }
      recognizer.on("error",failed);
      recognizer.on("partialresult",advance);
      recognizer.on("result",message=>{
        if(message.event==="result"&&message.result.text)words.push(message.result.text);
        advance();
      });
      advance();
     }catch{failed()}
    });
   }catch{failed()}
 });
}
