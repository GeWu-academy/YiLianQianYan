import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { BookOpen, CornerDownLeft } from "lucide-react";
import { listSkills, type SkillSummary } from "../../api/plugins";
import "./composerSkills.css";

export function slashSearch(text:string) {
  const token=/(?:^|\s)\/([^\s/\\:]{0,64})$/u.exec(text);
  return token ? {prefix:text.slice(0,text.length-token[1].length-1),query:token[1]} : null;
}

export function matchingSkills(skills:SkillSummary[],query:string){
  const q=query.trim().toLowerCase();
  function rank(item:SkillSummary){
    const names=[item.name,item.display_name??""].map(name=>name.toLowerCase());
    if(q && names.includes(q))return 0;
    if(q && names.some(name=>name.startsWith(q)))return 1;
    if(q && names.some(name=>name.includes(q)))return 2;
    return item.triggers?.some(rule=>rule.active)?3:item.editable?4:5;
  }
  return skills.filter(item=>item.compatibility?.runtime_ready!==false &&
    (!q || (item.name+" "+(item.display_name??"")+" "+item.description).toLowerCase().includes(q)))
    .sort((a,b)=>rank(a)-rank(b));
}

export function useComposerSkills(text:string,setText:(value:string)=>void,field:RefObject<HTMLTextAreaElement>,enabled:boolean){
  const listId=useId();
  const panel=useRef<HTMLDivElement>(null);
  const [catalog,setCatalog]=useState<SkillSummary[]>();
  const [error,setError]=useState("");
  const [active,setActive]=useState(0);
  const [open,setOpen]=useState(false);
  const added=useRef<string|null>(null);
  const token=enabled&&open ? slashSearch(text):null;
  const shown=!!token;
  const results=token&&catalog?matchingSkills(catalog,token.query):[];
  const current=Math.min(active,results.length-1);
  const optionId=current>=0?`${listId}-${current}`:undefined;

  useEffect(()=>{
    if(!shown)return;
    let live=true;
    setCatalog(undefined);setError("");
    void listSkills().then(result=>{
      if(!live)return;
      if(result.ok)setCatalog(result.data);
      else setError(result.error);
    }).catch(cause=>{if(live)setError(String(cause));});
    return ()=>{live=false;};
  },[shown]);
  useEffect(()=>{
    function reset(){setOpen(false);setCatalog(undefined);added.current=null;}
    window.addEventListener("yilian:profile-transition",reset);
    return ()=>window.removeEventListener("yilian:profile-transition",reset);
  },[]);
  useLayoutEffect(()=>{
    const popup=panel.current;
    if(!shown||!popup||!field.current)return;
    function place(){
      const box=field.current?.closest(".composer-card")?.getBoundingClientRect();
      if(!box||!popup)return;
      const above=box.top>innerHeight-box.bottom;
      popup.style.width=Math.max(1,Math.min(460,innerWidth-24,Math.max(310,box.width)))+"px";
      popup.style.left=Math.max(12,Math.min(box.left,innerWidth-popup.offsetWidth-12))+"px";
      popup.style.maxHeight=Math.max(92,Math.min(320,(above?box.top:innerHeight-box.bottom)-20))+"px";
      popup.style.top=above?"auto":box.bottom+7+"px";
      popup.style.bottom=above?innerHeight-box.top+7+"px":"auto";
    }
    place();
    window.addEventListener("resize",place);window.addEventListener("scroll",place,true);
    const observer=new ResizeObserver(place);observer.observe(field.current);
    return ()=>{observer.disconnect();window.removeEventListener("resize",place);window.removeEventListener("scroll",place,true);};
  },[field,shown]);
  useLayoutEffect(()=>{
    if(!shown||current<0)return;
    const parent=panel.current?.querySelector<HTMLElement>('[role="listbox"]');
    const option=parent?.querySelector<HTMLElement>('[aria-selected="true"]');
    if(!parent||!option)return;
    if(option.offsetTop<parent.scrollTop)parent.scrollTop=option.offsetTop;
    else if(option.offsetTop+option.offsetHeight>parent.scrollTop+parent.clientHeight)parent.scrollTop=option.offsetTop+option.offsetHeight-parent.clientHeight;
  },[shown,current,text]);

  const start=()=>{
    added.current=text;
    setText(text+(text&&!/\s$/.test(text)?" ":"")+"/");
    setActive(0);setOpen(true);
    field.current?.focus();
  };
  function change(value:string,caret:number){
    const next=caret===value.length && enabled && !!slashSearch(value);
    if(!next)added.current=null;
    setOpen(next);setActive(0);
  }
  function dismiss(){
    if(added.current!==null && token?.query==="")setText(added.current);
    added.current=null;setOpen(false);
  }
  function choose(item:SkillSummary){
    if(!token)return;
    const value=token.prefix+"使用技能「"+item.name+"」 ";
    added.current=null;setOpen(false);setText(value);
    requestAnimationFrame(()=>{field.current?.focus();field.current?.setSelectionRange(value.length,value.length);});
  }
  function keydown(e:KeyboardEvent<HTMLTextAreaElement>){
    if(!shown||e.shiftKey||e.altKey||e.metaKey||e.ctrlKey)return false;
    if(!["ArrowUp","ArrowDown","Enter","Escape"].includes(e.key))return false;
    e.preventDefault();e.stopPropagation();
    if(e.key==="Escape")dismiss();
    else if(e.key==="Enter"){if(results[current])choose(results[current]);}
    else if(results.length)setActive((current+(e.key==="ArrowDown"?1:-1)+results.length)%results.length);
    return true;
  }
  const menu=shown&&createPortal(
    <div className="skill-suggestions" ref={panel} onMouseDown={e=>e.preventDefault()}>
      <div><strong>选择技能</strong><small>↑↓ 选择　Enter 填入　Esc 退出</small></div>
      <div role="listbox" aria-label="可用技能建议" id={listId} className="scrollbar-thin">
        {results.map((row,i)=><button type="button" role="option" tabIndex={-1} key={row.name} id={`${listId}-${i}`}
          aria-selected={current===i} onClick={()=>choose(row)}>
          <BookOpen size={16} aria-hidden="true"/>
          <span><strong>{row.name}</strong><small>{row.description||row.source}</small></span>
          {current===i&&<CornerDownLeft size={15} aria-hidden="true"/>}
        </button>)}
      </div>
      {results.length===0&&<p role="status">{error||(!catalog?"正在读取技能…":"没有匹配的可用技能，按 Esc 可继续输入原文。")}</p>}
    </div>,document.body);
  return {menu,shown,start,change,dismiss,keydown,optionId,listId};
}
