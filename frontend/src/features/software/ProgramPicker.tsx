import {useEffect,useState} from "react";
import type {RunningProgram as Program} from "../../surfaces/desktop/desktopWorkbenchApi";
import {AppWindow,Search,RefreshCw} from "lucide-react";
import {softwareDisplayExecutable} from "./softwareForm";


export type {Program};

export function ProgramPicker({choose,disabled}:{choose:(item:Program)=>void;disabled:boolean}){
 const [source,setSource]=useState<"running"|"links">("running");
 const [items,setItems]=useState<Program[]>(),[error,setError]=useState("");
 const [query,search]=useState(""),[revision,reload]=useState(0);
 useEffect(()=>{
   let live=true;setItems(undefined);setError("");
   void import("../../surfaces/desktop/desktopWorkbenchApi").then(api=>api.softwarePrograms(source)).then(list=>{if(live)setItems(list)})
    .catch(e=>{if(live)setError(String(e))});
   return ()=>{live=false};
 },[source,revision]);
 const word=query.trim().toLocaleLowerCase();
 const found=items?.filter(item=>[item.name,item.title,item.executable.split(/[\\/]/).pop()??""].some(t=>t.toLocaleLowerCase().includes(word)));
 return <section className="program-picker" aria-label="从应用选择">
  <div className="program-sources">
   <button type="button" aria-pressed={source==="running"} onClick={()=>setSource("running")}>正在运行</button>
   <button type="button" aria-pressed={source==="links"} onClick={()=>setSource("links")}>开始菜单与桌面</button>
   <button type="button" title="重新扫描" aria-label="重新扫描" onClick={()=>reload(v=>v+1)}><RefreshCw size={15}/></button>
  </div>
  <label className="program-search"><Search size={16}/><input type="search" placeholder="输入应用或窗口名，例如 微信" aria-label="搜索软件" value={query} onChange={e=>search(e.target.value)}/></label>
  <div className="program-list">
    {error?<p role="alert">{error}</p>:!found?<p role="status">正在查找应用…</p>:!found.length?<p>没有找到，试试另一个来源或下方的文件选择。</p>:
      found.map(item=><button key={item.identity?.hwnd??item.executable} type="button" disabled={disabled} title={softwareDisplayExecutable(item.executable)}
        onClick={()=>choose(item)}><AppWindow size={18}/><span><b>{item.name}</b><small>{item.title||softwareDisplayExecutable(item.executable)}</small></span></button>)}
  </div>
 </section>;
}
