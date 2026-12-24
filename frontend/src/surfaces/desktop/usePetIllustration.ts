import {useEffect,useState} from "react";
import {loadPetIllustration} from "./petModel";
import {PET_MODEL_CHANGE} from "./petPreferences";

export function usePetIllustration(){
  const [src,setSrc]=useState<string>();
  const [error,setError]=useState("");
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    const change=(e:StorageEvent)=>{if(e.key===PET_MODEL_CHANGE)refresh(v=>v+1);};
    window.addEventListener("storage",change);
    return ()=>window.removeEventListener("storage",change);
  },[]);
  useEffect(()=>{
    let active=true,url:string|undefined;
    void loadPetIllustration().then(blob=>{
      if(!active)return;
      setError("");
      url=blob?URL.createObjectURL(blob):undefined;
      setSrc(url);
    }).catch(()=>{if(active)setError("无法读取本地立绘，请重新导入。");});
    return ()=>{active=false;if(url)URL.revokeObjectURL(url);};
  },[revision]);
  return {src,error,reload:()=>refresh(v=>v+1)};
}
