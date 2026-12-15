import {useEffect,useRef,useState} from "react";
import {Check,Clock3,ScanLine,ShieldCheck} from "lucide-react";
import {Button,Modal} from "../../components/ui";
import {readWechatConversation,readWechatFrame,type ChatReading,type SoftwareSession} from "../../api/software";
import {chatRows,excerpt} from "./managedPolicy";
import {softwareError} from "./softwareForm";
import "./managed.css";

interface Props {
 chat:ChatReading;session:SoftwareSession;frameAllowed:boolean;onClose:()=>void;onUse:(text:string)=>void;
}
const kinds:Record<string,string>={text:"文字",image:"图片",voice:"语音",file:"文件",other:"消息"};
export default function ReadingReview({chat,session,frameAllowed,onClose,onUse}:Props){
 const [rows,update]=useState(()=>chatRows(chat));
 const [chosen,set]=useState<number[]>(()=>rows.flatMap((row,i)=>row.kind!=="separator"&&row.sender?[i]:[]));
 const [index,focus]=useState(()=>Math.max(0,rows.findIndex(r=>r.kind!=="separator")));
 const [layout,view]=useState("自动");
 const [frame,show]=useState(""),[error,fail]=useState(""),[busy,lock]=useState(false);
 const [editing,edit]=useState<number>();
 const [time]=useState(()=>new Date().toLocaleTimeString("zh-CN"));
 const alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const text=excerpt(chat.title,rows,chosen);
 const current=rows[index],bounds=current?.bounds;
 const available=frameAllowed&&session.window.visible&&!session.window.minimized;
 const mode=layout==="自动"?(frame?"并排":"识别结果"):layout;
 function toggle(i:number){set(old=>old.includes(i)?old.filter(x=>x!==i):[...old,i]);}
 async function check(capture:boolean){
  lock(true);fail("");
  try{
   const snapshot=capture?await readWechatFrame(session):null;
   const fresh=await readWechatConversation(session);
   if(!alive.current)return;
   if(fresh.title!==chat.title||JSON.stringify(fresh.messages)!==JSON.stringify(chat.messages)){
     show("");fail("会话或消息已有变化。关闭后重新读取，避免带入过期内容。");return;
   }
   if(snapshot){show(snapshot.png);view("并排");}
   else if(text)onUse(text);
  }catch(e){if(alive.current)fail(softwareError(e))}
  finally{if(alive.current)lock(false)}
 }
 return <Modal open title="核对微信消息" layout="viewer" onClose={onClose} className="mr-dialog" footer={<>
    <span className="mr-count" role="status">已选 {chosen.length} 条</span>
    <Button variant="secondary" onClick={onClose}>取消</Button>
    <Button disabled={!text||busy} onClick={()=>void check(false)}>{busy?"正在核对…":"带入 AI 对话"}</Button></>}>
   <div className="mr-top"><div><h3>{chat.title}</h3><small><Clock3 size={14}/> {time} 读取 · 控件快照</small></div>
    <div className="mr-options">{["自动","并排","原窗口","识别结果"].map(m=><button key={m} type="button" aria-pressed={layout===m} disabled={!frame&&(m==="并排"||m==="原窗口")} onClick={()=>view(m)}>{m}</button>)}</div>
    {available&&!frame&&<Button size="sm" disabled={busy} variant="secondary" onClick={()=>void check(true)}>获取原画面对照</Button>}</div>
   {error&&<p role="alert" className="software-error">{error}</p>}
   <p className="mr-help">{chat.draft?"检测到未发送草稿，已排除。":""}未标明发言人的消息请手动勾选。时间分隔线不作为消息带入。</p>
   <div className="mr-body" data-layout={mode}>
    {mode!=="识别结果"&&frame&&<section className="mr-source">
      <div className="mr-visual"><img alt="本次微信窗口快照" src={"data:image/png;base64,"+frame}/>
       {rows.map((r,i)=>r.bounds&&<button key={i} type="button" aria-label={"定位消息 "+(i+1)} aria-pressed={index===i} onClick={()=>{focus(i);document.getElementById("mr-line-"+i)?.scrollIntoView({block:"nearest"})}} style={{left:r.bounds[0]*100+"%",top:r.bounds[1]*100+"%",width:r.bounds[2]*100+"%",height:r.bounds[3]*100+"%"}}/>)}
      </div><p>{bounds?"原窗口中的消息区域 · 位置仅供对照":"此行没有可核对的坐标"}</p>
     </section>}
    {mode!=="原窗口"&&<section className="mr-lines">
      {!rows.length&&<p>本次未读到消息。可返回后尝试框选识别。</p>}
      {rows.map((r,i)=>r.kind==="separator"?<div className="mr-divider" key={i}>{r.text}</div>:
        <div className="mr-line" key={i} id={"mr-line-"+i} data-active={index===i}>
         <input type="checkbox" disabled={busy} aria-label={"选择消息 "+(i+1)} checked={chosen.includes(i)} onChange={()=>toggle(i)}/>
         <div><button type="button" onClick={()=>focus(i)} className="mr-msg">
          <span><b>{r.sender||"发言人待核对"}</b> {r.time||""} · {kinds[r.kind]||"消息"}{r.direction==="right"?" · 右侧":r.direction==="left"?" · 左侧":""}</span>
          {r.text}</button>
          {editing===i&&<div className="mr-correct"><input aria-label="更正发言人" placeholder="发言人" value={r.sender??""} onChange={e=>update(rows.map((v,n)=>n===i?{...v,sender:e.target.value}:v))}/>
           <textarea aria-label="更正正文" rows={3} value={r.text} onChange={e=>update(rows.map((v,n)=>n===i?{...v,text:e.target.value}:v))}/></div>}</div>
         <button type="button" className="mr-edit" disabled={busy} onClick={()=>{focus(i);edit(editing===i?undefined:i)}}>{editing===i?<Check size={15}/>:<ScanLine size={15}/>}{editing===i?"完成":"校对"}</button>
        </div>)}
    </section>}
   </div>
   <p className="mr-help"><ShieldCheck size={15}/> 仅把已选内容放入草稿，不自动发送。{!available?"当前仅使用文字，不采集窗口画面。":""}</p>
 </Modal>
}
