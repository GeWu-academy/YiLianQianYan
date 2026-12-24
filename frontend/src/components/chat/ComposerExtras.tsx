import {useEffect,useRef,useState} from "react";
import {BookOpen,FileAudio,Monitor,Paperclip,PhoneCall,Plus,X} from "lucide-react";
import {ComposerPopover} from "./ComposerPopover";
import {useRecognitionMode} from "../../features/voice/recognitionMode";
import {showToast} from "../ui";

type Props={
  attach:()=>void; capture?:()=>void; call?:()=>void; blocked:boolean;
  voiceBusy:boolean;insert:(text:string)=>void;
  skill?:()=>void;
};
export default function ComposerExtras({attach,capture,call,blocked,voiceBusy,insert,skill}:Props){
 const file=useRef<HTMLInputElement>(null);
 const current=useRef<AbortController>();
 const [progress,status]=useState("");
 const mode=useRecognitionMode();
 useEffect(()=>()=>current.current?.abort(),[]);
 function cancel(){current.current?.abort();status("")}
 async function read(blob:File){
   const op=new AbortController();current.current=op;status("正在转写…");
   try{
     const {localDictation}=await import("../../features/voice/offlineStt");
     if(op.signal.aborted)return;
     const result=await localDictation(blob,op.signal,s=>{if(!op.signal.aborted)status(s)});
     if(!op.signal.aborted)insert(result);
   }catch(e){if(!op.signal.aborted)showToast(e instanceof Error?e.message:"音频识别失败","error")}
   finally{if(!op.signal.aborted)status("")}
 }
 return <>
   <ComposerPopover label="添加与更多" className="composer-add" trigger={<Plus size={19}/>}>
    {close=><div className="composer-extras">
     <button type="button" disabled={blocked} onClick={()=>{close();attach()}}><Paperclip size={17}/>导入资源</button>
     {skill&&<button type="button" onClick={()=>{close();skill()}}><BookOpen size={17}/>选择技能<kbd className="ml-auto text-xs">/</kbd></button>}
     {capture&&<button type="button" disabled={blocked} onClick={()=>{close();capture()}}><Monitor size={17}/>选取屏幕画面</button>}
     {mode==="local"&&<button type="button" disabled={voiceBusy||!!progress} onClick={()=>{close();file.current?.click()}}><FileAudio size={17}/>转写音频文件</button>}
     {call&&<button type="button" disabled={voiceBusy} onClick={()=>{close();call()}}><PhoneCall size={17}/>与小涟语音对话</button>}
    </div>}
   </ComposerPopover>
   <input hidden type="file" ref={file} aria-label="本地音频文件" accept="audio/*" onChange={e=>{const item=e.target.files?.[0];e.target.value="";if(item)void read(item)}}/>
   {progress&&<button type="button" className="composer-converting" aria-label="取消音频转写" onClick={cancel}>{progress}<X size={14}/></button>}
 </>
}
