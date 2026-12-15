import {groupActivity,references} from "./feedGroups";
import {useRef,useState} from "react";
import {Heart,MessageCircle,Plus,Trash2,ChevronRight} from "lucide-react";
import {Button} from "../../components/ui";
import type {Activity,Goal} from "../../api/proactive";
import {when} from "./presentation";
import "./feed.css";

type Note={id:string;text:string;at:number};
type FeedData={posts:Note[];likes:string[];comments:Record<string,Note[]>};
const storage="yilian.activity.private.v1";
function initial():FeedData{
 try{const saved=JSON.parse(localStorage.getItem(storage)??"null");if(saved?.posts&&saved.likes&&saved.comments)return saved}catch{}
 return {posts:[],likes:[],comments:{}};
}
export default function ActivityFeed({events,goals,search,open}:{events:Activity[];goals:Goal[];search:string;open:(id:string)=>void}){
 const [data,set]=useState(initial),[text,change]=useState(""),[reply,select]=useState(""),[comment,write]=useState(""),[error,fail]=useState("");
 const editor=useRef<HTMLTextAreaElement>(null);
 const note=(value:string)=>({id:crypto.randomUUID(),text:value.trim(),at:Date.now()});
 function save(next:FeedData){
   try{localStorage.setItem(storage,JSON.stringify(next));set(next);fail("");return true}
   catch{fail("本机存储空间不足，请保留草稿并清理旧记录。");return false}
 }
 const rows=[...groupActivity(events,new Set(goals.filter(g=>g.kind==="software").map(g=>g.id))),...data.posts.map(n=>({id:n.id,ids:[n.id],times:[n.at],kind:"post",summary:n.text,title:"",at:n.at,goal_id:"",own:true}))]
   .filter(e=>[e.summary,e.title].join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a,b)=>b.at-a.at);
 function remove(id:string){
  const comments={...data.comments};delete comments[id];
  save({posts:data.posts.filter(n=>n.id!==id),likes:data.likes.filter(v=>v!==id),comments});
 }
 return <div className="life-feed">
  <form className="life-post" onSubmit={e=>{e.preventDefault();if(!text.trim())return;if(save({...data,posts:[note(text),...data.posts]})){change("");editor.current?.focus()}}}>
   <span className="life-avatar">我</span><textarea ref={editor} rows={2} aria-label="写点动态" value={text} maxLength={1000} placeholder="分享今天的心情…" onChange={e=>change(e.target.value)}/>
   <div><small>仅自己可见 · 保存在本机</small><Button type="submit" size="sm" disabled={!text.trim()}><Plus size={14}/>发布动态</Button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {!rows.length&&<p className="life-blank">{search?"没有匹配的动态":"这里会显示你的动态和小涟的跟进记录。"}</p>}
  {rows.map(r=>{
   const keys=references(r);
   const liked=keys.some(id=>data.likes.includes(id));
   const notes=keys.flatMap(id=>data.comments[id]??[]).sort((a,b)=>a.at-b.at);
   const linked=!r.own&&goals.some(g=>g.id===r.goal_id);
   return <article className="life-card" key={r.id}>
    {r.own?<span className="life-avatar">我</span>:<img src="/favicon.png" className="life-avatar" alt=""/>}
    <div className="life-copy">
     <div className="life-head"><b>{r.own?"我":"小涟"}</b><time title={new Date(r.at).toLocaleString()}>{when(r.at)}</time></div>
     {r.title&&<strong>{r.title.replace(/^(.{1,30}) · \1(?=当前会话|窗口|收到)/,"$1 · ")}</strong>}
     <p>{r.times.length>1&&r.kind==="updated"?"已合并到同一项跟进，以下为更新记录。":r.summary}</p>
     {r.times.length>1&&<details className="life-changes"><summary>共 {r.times.length} 次更新 · 查看记录</summary>
       <ol>{r.times.map((t,i)=><li key={r.ids[i]}><time dateTime={new Date(t).toISOString()}>{new Date(t).toLocaleString("zh-CN",{hour12:false})}</time>{i===0?" · 最近一次":""}</li>)}</ol>
     </details>}
     <div className="life-actions">
      <button aria-pressed={liked} onClick={()=>save({...data,likes:liked?data.likes.filter(v=>!keys.includes(v)):[...data.likes,r.id]})}><Heart size={16} fill={liked?"currentColor":"none"}/>{liked?"已赞":"赞"}</button>
      <button onClick={()=>{select(reply===r.id?"":r.id);write("")}}><MessageCircle size={16}/>评论 {notes.length||""}</button>
      {linked&&<button onClick={()=>open(r.goal_id)}>查看跟进<ChevronRight size={15}/></button>}
      {r.own&&<button className="life-delete" title="删除动态" aria-label="删除动态" onClick={()=>{if(window.confirm("删除这条本机动态和评论？"))remove(r.id)}}><Trash2 size={15}/></button>}
     </div>
     {notes.map(n=><p key={n.id} className="life-note"><b>我　</b>{n.text}<button aria-label="删除评论" onClick={()=>save({...data,comments:{...data.comments,...Object.fromEntries(keys.map(k=>[k,(data.comments[k]??[]).filter(v=>v.id!==n.id)]))}})}><Trash2 size={14}/></button></p>)}
     {reply===r.id&&<form className="life-reply" onSubmit={e=>{e.preventDefault();if(comment.trim()&&save({...data,comments:{...data.comments,[r.id]:[...(data.comments[r.id]??[]),note(comment)]}})){write("");select("")}}}>
      <input aria-label="评论内容" autoFocus placeholder="写下本机评论" maxLength={400} value={comment} onChange={e=>write(e.target.value)}/>
      <Button type="submit" size="sm" disabled={!comment.trim()}>发表</Button>
     </form>}
    </div>
   </article>
  })}
 </div>
}
