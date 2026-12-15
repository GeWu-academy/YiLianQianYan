import {useSyncExternalStore} from "react";

export type RecognitionMode = "local" | "cloud";
const key="yilian.voice.recognition.v1";
const changed="yilian:recognition-mode";
export function recognitionMode():RecognitionMode {
  return typeof window!=="undefined" && window.localStorage.getItem(key)==="cloud"?"cloud":"local";
}
export function setRecognitionMode(mode:RecognitionMode){
  window.localStorage.setItem(key,mode);
  window.dispatchEvent(new Event(changed));
}
function listen(notify:()=>void){
  window.addEventListener(changed,notify);
  window.addEventListener("storage",notify);
  return ()=>{window.removeEventListener(changed,notify);window.removeEventListener("storage",notify)};
}
export function useRecognitionMode(){
  return useSyncExternalStore(listen,recognitionMode,()=>"local");
}
