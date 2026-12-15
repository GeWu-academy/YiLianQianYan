import WindowLens from "./WindowLens";
import {useEffect,useRef,useState} from "react";
import {BookOpen,ChevronRight,ClipboardCheck,Eye,Layers,ScanText,ShieldCheck,Target} from "lucide-react";
import {Button,Modal} from "../../components/ui";
import {readWindowText,inspectSoftware,readWechatConversation,saveMountRules,type SoftwareRegistration,type SoftwareSession,type SoftwareCapabilityEvidence,type SoftwareMonitorStatus,type MountRules,type InspectedControl} from "../../api/software";
import {emptyRules,profileFor,profileHints,proofs,chatRows} from "./managedPolicy";
import {softwareError} from "./softwareForm";
import "./managed.css";

interface Props {
 app:SoftwareRegistration;s:SoftwareSession;evidence?:SoftwareCapabilityEvidence;monitor?:SoftwareMonitorStatus;
 rules?:MountRules;refresh:()=>Promise<void>;read?:()=>void;crop?:()=>void;
 move?:()=>void;recover:()=>void;edit:()=>void;embed:()=>void;busy:boolean;
}
function Rules({app,rules=emptyRules,refresh,close}:Props&{close:()=>void}){
 const [next,set]=useState(rules),[names,change]=useState(rules.conversations.join("\n"));
 const [busy,lock]=useState(false),[error,fail]=useState("");
 async function save(){
  lock(true);fail("");
  try{
   await saveMountRules(app.id,{...next,conversations:names.split("\n").map(n=>n.trim()).filter(Boolean)});
   await refresh();close();
  }catch(e){fail(softwareError(e))}finally{lock(false)}
 }
 return <Modal open title={"托管规则 · "+app.name} onClose={close} closeDisabled={busy} className="mr-rules" footer={<>
  <Button variant="secondary" disabled={busy} onClick={close}>取消</Button>
  <Button loading={busy} onClick={()=>void save()}>保存规则</Button></>}>
  <div className="mr-form">
   <p>在现有许可内进一步限制任务。这里的选择不会增加 AI 权限。</p>
   {app.adapter==="wechat"&&<label>只允许以下会话
    <textarea aria-label="允许的会话" value={names} rows={4} onChange={e=>change(e.target.value)} placeholder="每行一个完整会话标题，留空不限制会话"/>
    <small>按完整标题匹配，同名会话无法区分。设置后关闭整窗识别、通用控件和跨会话发送。只读指定会话仍需正文许可。</small>
   </label>}
   {([["block_monitor","暂停后台内容与通知检测"],["block_actions","禁止 AI 操作控件和填写草稿"],["block_send","禁止微信发送"]] as const).map(([key,label])=>
     key==="block_send"&&app.adapter!=="wechat"?null:<label className="mr-rule" key={key}><input type="checkbox" checked={next[key]} onChange={e=>set({...next,[key]:e.target.checked})}/>{label}</label>)}
   <small>后台进程检查单独保留。对外发送仍需核对收件人与正文。</small>
   {error&&<p role="alert" className="software-error">{error}</p>}
  </div></Modal>
}
type Step=Pick<InspectedControl,"name"|"role"|"invoke"|"editable">;
type Version={at:number;steps:Step[]};
function Learn({app,controls,scan,busy}:{app:SoftwareRegistration;controls:InspectedControl[];scan:()=>Promise<InspectedControl[]>;busy:boolean}){
 const key="yilian.software.steps.v1."+app.id+"."+app.revision;
 const [saved,remember]=useState<Version[]>(()=>JSON.parse(localStorage.getItem(key)??"[]"));
 const [steps,set]=useState<Step[]>(saved[0]?.steps??[]);
 const [result,report]=useState("");
 function persist(list:Version[]){localStorage.setItem(key,JSON.stringify(list));remember(list)}
 function revise(list:Step[]){set(list);report("")}
 const select=(c:InspectedControl):Step=>({name:c.name,role:c.role,invoke:c.invoke,editable:c.editable});
 const candidates=controls.filter(c=>c.name.trim()&&(c.invoke||c.editable));
 async function verify(){
  const fresh=await scan();if(!fresh.length){report("没有取得当前控件，尚未完成检查。");return}
  const missing=steps.findIndex(s=>fresh.filter(c=>c.enabled&&c.name===s.name&&c.role===s.role&&c.editable===s.editable&&c.invoke===s.invoke).length!==1);
  report(missing<0?"逐项定位成功，未执行点击或输入。":"第 "+(missing+1)+" 步无法唯一定位，请重新选择控件。");
 }
 return <div className="mr-learn"><div className="mr-top"><b>学习界面路径</b>
  <Button disabled={busy||!app.allow_observe} size="sm" variant="secondary" onClick={()=>void scan()}>读取可用控件</Button></div>
  <p>点选控件示范顺序，再重新定位。仅保存控件名称和类型到本机，不记录输入值，不替你点击。</p>
  <div className="mr-tags">{candidates.map((c,i)=><button key={i} onClick={()=>revise([...steps,select(c)])}>＋ {c.name}</button>)}</div>
  <ol>{steps.map((s,i)=><li key={i}>{s.name} · {s.role} <button onClick={()=>revise(steps.filter((_,n)=>i!==n))}>移除</button></li>)}</ol>
  <div className="mr-top"><Button size="sm" disabled={busy||!steps.length} onClick={()=>void verify()}>只读复验</Button>
  <Button size="sm" disabled={!steps.length} variant="secondary" onClick={()=>{persist([{at:Date.now(),steps},...saved].slice(0,10));report("已保存本机版本")}}>保存版本</Button>
  {saved.length>0&&<button onClick={()=>{persist([]);revise([])}}>清除记录</button>}</div>
  <p role="status">{result}</p>
  {saved.map((v,i)=><div key={v.at} className="mr-proof"><span>{new Date(v.at).toLocaleString()} · {v.steps.length} 步</span>
  <button onClick={()=>{revise(v.steps);persist([v,...saved.filter(item=>item.at!==v.at)])}}>{i===0?"载入":"回退到此版"}</button></div>)}
 </div>
}
export default function ManagedBoard(props:Props){
 const {app,s,evidence,monitor,rules=emptyRules,read,crop,move,recover,edit,embed}=props;
 const [tab,choose]=useState("工作台"),[showRules,open]=useState(false);
 const [loading,lock]=useState(false),[error,fail]=useState("");
 const [controls,fill]=useState<InspectedControl[]>([]);
 const [last,record]=useState<{at:number;message:string;identified?:string}>();
 const alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const template=profileFor(app),chat=template==="聊天",busy=loading||props.busy;
 const hidden=!s.window.visible||s.window.minimized;
 const away=s.window.mode==="virtual"||s.window.mode==="isolated";
 const inspectable=s.state==="active"&&app.allow_observe;
 const protectedChat=rules.conversations.length>0;
 const tasks=proofs(app,s,rules,evidence,monitor);
 if(last){
   tasks[2]={name:chat&&!last.identified?"识别界面控件":tasks[2].name,status:"本次已读",detail:last.message,at:last.at};
   if(last.identified)tasks.splice(3,0,{name:"核对发言人",status:"待核对",detail:last.identified,at:last.at});
 }
 async function scan():Promise<InspectedControl[]>{
  lock(true);fail("");record(undefined);fill([]);
  try{
   if(chat&&app.allow_content&&tab!=="学习路径"){
    const result=await readWechatConversation(s);
    const rows=chatRows(result).filter(r=>r.kind!=="separator");
    if(alive.current)record({at:Date.now(),message:result.title+" · "+rows.length+" 条消息",identified:"提取到 "+rows.filter(r=>r.sender).length+" 个发言人标签，共 "+rows.length+" 条。未标明的请人工核对。"});
    return [];
   }
   const report=await inspectSoftware(s);
   if(!report.controls.length)throw new Error("软件没有提供可读控件。请检查窗口和许可。");
   if(alive.current){fill(report.controls);record({at:Date.now(),message:"读取到 "+report.controls.length+" 个控件 · 部分界面"});}
   return report.controls;
  }catch(e){if(alive.current)fail(softwareError(e));return []}
  finally{if(alive.current)lock(false)}
 }
 const [query,filter]=useState("");
 const [layout,view]=useState("自动");
 const [ocr,transcribe]=useState("");
 const canPreview=inspectable&&!protectedChat&&!showRules;
 const mode=layout==="自动"?(hidden||!canPreview?"识别结果":"并排"):layout;
 async function recognize(){
   lock(true);fail("");transcribe("");
   try{const out=await readWindowText(s);if(alive.current)transcribe((out.text||"未检测到文字")+(out.truncated?"（仅部分文字）":""))}
   catch(e){if(alive.current)fail(softwareError(e))}finally{if(alive.current)lock(false)}
 }
 return <section className="mr-board" aria-label="软件工作台">
  <div className="mr-top"><div className="mr-options">{([["工作台",Layers],["任务验收",ClipboardCheck],["学习路径",BookOpen]] as const).map(([key,Icon])=>
    <button key={String(key)} aria-pressed={tab===key} disabled={busy} onClick={()=>{choose(String(key));fail("")}}><Icon size={16}/>{String(key)}</button>)}</div>
    {tab==="工作台"&&<div className="mr-options" aria-label="视图">{["自动","并排","原窗口","识别结果"].map(m=><button key={m} disabled={!canPreview&&(m==="原窗口"||m==="并排")} aria-pressed={layout===m} onClick={()=>view(m)}>{m}</button>)}</div>}
    <button className="mr-link" disabled={busy} onClick={()=>open(true)}><ShieldCheck size={16}/>托管规则</button>
  </div>
  <div className="mr-scroll">
   {error&&<p role="alert" className="software-error">{error}</p>}
   {tab==="工作台"&&<div className="mr-split" data-mode={mode}>
   {mode!=="识别结果"&&<WindowLens name={app.name} session={s} allowed={canPreview}/>}
   {mode!=="原窗口"&&<section className="mr-result">
    <div className="mr-top"><div><small>{template}模板 · {s.window.mode==="isolated"?"独立桌面":away?"后台桌面":"主桌面"}</small>
     <h3>{hidden?(s.window.minimized?"窗口已最小化":"窗口已隐藏"):app.name+" · "+(away?"后台运行":"独立显示")}</h3></div>
     {away?<Button onClick={move} disabled={busy||s.state!=="active"}>{s.window.mode==="isolated"?"进入独立桌面":"带回原窗口"}</Button>:
       hidden?<Button disabled={busy} onClick={recover}>恢复窗口</Button>:<Button variant="secondary" onClick={embed} disabled={busy||!s.window.embedding_supported||s.state!=="active"}>嵌回忆涟千言</Button>}
    </div>
    <p>{hidden&&chat&&!s.window.visible?"若无法唤起，请双击系统托盘的微信图标。回来后会重新检查窗口。":profileHints[template]}</p>
    <div className="mr-top">
     {!inspectable?<Button size="sm" onClick={edit} disabled={busy}>检查许可</Button>:
     chat&&app.allow_content?<Button size="sm" onClick={read} disabled={busy}><ScanText size={16}/>核对消息</Button>:
     <Button size="sm" disabled={busy||protectedChat} onClick={()=>void scan()}><Eye size={16}/>读取控件</Button>}
     {chat&&crop&&inspectable&&!hidden&&!protectedChat&&<Button size="sm" variant="secondary" disabled={busy} onClick={crop}>框选文字</Button>}
     {canPreview&&!hidden&&app.allow_window_ocr&&<Button size="sm" variant="secondary" disabled={busy} onClick={()=>void recognize()}>本机识字</Button>}
     </div>
    {ocr&&<details open><summary>窗口文字 · 本机 OCR</summary><div className="mr-ocr">{ocr}</div></details>}
    {!controls.length&&<div className="mr-mini">
     {tasks.filter(t=>["读取当前会话","识别界面控件","发现新消息","后台操作","监测内容变化"].includes(t.name)).map(t=><div className="mr-proof" key={t.name}><b>{t.name}</b><span data-ok={["已核对","已读取","本次已读"].includes(t.status)}>{t.status}</span></div>)}
     <button className="mr-link" onClick={()=>choose("任务验收")}>检查当前能力<ChevronRight size={15}/></button>
    </div>}
    {last&&<p role="status">{last.message} · {new Date(last.at).toLocaleTimeString()} 快照</p>}
    {!!controls.length&&<><input type="search" className="mr-filter" placeholder="查找控件名称、类型和正文" value={query} onChange={e=>filter(e.target.value)}/>
     {controls.filter(c=>[c.name,c.role,c.text].join(" ").toLowerCase().includes(query.toLowerCase())).map((c,i)=>
       <div className="mr-proof" key={i}><div><b>{c.name||c.role}</b><p>{c.text&&c.text!==c.name?c.text:c.role}</p></div><span>{!c.enabled?"不可用":c.editable?"输入框":c.invoke?"可调用":"只读"}</span></div>)}</>}
   </section>}</div>}
   {tab==="任务验收"&&<>
    <div className="mr-top"><h3>当前窗口能做什么</h3>
     <Button size="sm" disabled={busy||!inspectable} onClick={()=>void scan()}><Target size={16}/>{loading?"检查中…":"只读检查"}</Button></div>
    <p>读取已授权内容，不输入、不发送。切换桌面或权限后重新检查。</p>
    {tasks.map(t=><div key={t.name} className="mr-proof"><div><b>{t.name}</b><p>{t.detail} {t.at?new Date(t.at).toLocaleTimeString():""}</p></div>
      <span data-ok={["已核对","已读取","本次已读"].includes(t.status)}>{t.status}</span></div>)}
   </>}
   {tab==="学习路径"&&(protectedChat?<p>当前限定了微信会话，不能学习整窗控件。</p>:<Learn app={app} controls={controls} scan={scan} busy={busy}/>)}
  </div>
  {showRules&&<Rules {...props} close={()=>open(false)}/>}
 </section>
}
