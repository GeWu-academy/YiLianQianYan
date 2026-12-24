import {useRef,useState,type ChangeEvent} from "react";
import {ImagePlus,PawPrint} from "lucide-react";
import {Button} from "../../components/ui";
import {openDesktopPet} from "../../features/voice/floatingSurface";
import {savePetIllustration} from "./petModel";
import {prepareIllustration} from "./petShape";
import {petPoses,type DesktopPetPreferences,type PetPose} from "./petPreferences";
import {usePetIllustration} from "./usePetIllustration";
import PetArtwork from "./PetArtwork";
import "./petAppearance.css";

export default function PetAppearanceEditor({value,update,model,busy}: {
  value: DesktopPetPreferences; update: (changes:Partial<DesktopPetPreferences>)=>void;
  model?:string;busy:boolean;
}){
  const input=useRef<HTMLInputElement>(null);
  const {src,error:readError,reload}=usePetIllustration();
  const [saving,setSaving]=useState(false);
  const [info,explain]=useState("");
  const [error,warn]=useState("");
  const [remove,confirmRemove]=useState(false);
  const selected=value.source??"automatic";
  const pose=value.pose??"full";
  const portrait=selected==="illustration"&&!!src;
  const live=!!model&&(selected==="model"||selected==="automatic");
  async function perform(action:()=>Promise<void>){
    warn("");explain("");setSaving(true);
    try{await action();}catch(e){warn(e instanceof Error?e.message:String(e));}
    finally{setSaving(false);}
  }
  function pick(event:ChangeEvent<HTMLInputElement>){
    const file=event.target.files?.[0];
    event.target.value="";
    if(!file)return;
    void perform(async()=>{
      const {blob,transparent}=await prepareIllustration(file);
      await savePetIllustration(blob);
      reload();update({source:"illustration"});confirmRemove(false);
      explain(transparent?"已裁去透明留白并保存到本机。":"已保存。不透明图片会按整张图片响应鼠标。");
    });
  }
  return <div className="pet-editor">
    <div className="pet-preview" aria-label="桌宠取景预览">
      {live?<span>{model}</span>:<PetArtwork key={portrait?src:"default"} src={portrait?src:import.meta.env.BASE_URL+"desktop-pet/xilian/still.webp"} pose={pose}/>}
    </div>
    <div className="pet-edit-tools">
      <div className="pet-edit-title"><strong>桌宠形象</strong>
        <Button size="sm" variant="secondary" disabled={saving||busy} onClick={()=>void perform(()=>openDesktopPet())}><PawPrint size={15}/>显示桌宠</Button>
      </div>
      <label>来源
        <select aria-label="桌宠形象来源" className="ui-input" value={selected} disabled={saving||busy} onChange={e=>update({source:e.target.value as DesktopPetPreferences["source"]})}>
          <option value="automatic">自动 · 模型或伙伴头像</option>
          <option value="builtin">内置小涟</option>
          {src&&<option value="illustration">我的立绘</option>}
          {model&&<option value="model">Live2D · {model}</option>}
        </select>
      </label>
      <div role="group" className="pet-poses" aria-label="桌宠取景">
        {(Object.keys(petPoses) as PetPose[]).map(key=><button key={key} type="button" aria-pressed={pose===key}
          onClick={()=>update({pose:key})}>{petPoses[key]}</button>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <input type="file" ref={input} hidden aria-label="选择桌宠立绘" accept="image/png,image/webp,image/jpeg" onChange={pick}/>
        <Button size="sm" disabled={saving||busy} onClick={()=>input.current?.click()}><ImagePlus size={15}/>{src?"更换立绘":"导入立绘"}</Button>
        {src&&<Button size="sm" variant="ghost" disabled={saving||busy} onClick={()=>{
          if(!remove){confirmRemove(true);return;}
          void perform(async()=>{await savePetIllustration(null);reload();if(portrait)update({source:"builtin"});confirmRemove(false);explain("已移除本机副本，原图保留。");});
        }}>{remove?"确认移除副本":"移除立绘"}</Button>}
        {remove&&<Button size="sm" variant="ghost" onClick={()=>confirmRemove(false)}>取消</Button>}
      </div>
      <small>推荐透明背景 PNG 或 WebP，也可导入 JPEG。取景从原图上沿裁切，透明部分不挡鼠标。{live?"请在桌宠窗口查看模型。":selected==="automatic"?"预览以小涟为例。":""}</small>
      {info&&<small role="status">{info}</small>}
      {(error||readError)&&<small role="alert">{error||readError}</small>}
    </div>
  </div>;
}
