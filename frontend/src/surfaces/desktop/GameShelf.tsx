import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,Gamepad2,ImagePlus,Play,Plus,RotateCcw,Settings2,Star,Search,X,ArrowDownWideNarrow} from "lucide-react";
import {Button,Input,Modal} from "../../components/ui";
import type {Card,DesktopPage,Snapshot} from "./desktopWorkbenchApi";
import {MAX_CARDS_PER_PAGE} from "./workbenchGrid";
import {initialFavorites,orderGames,usageLabel,useGameLibrary} from "./gameLibrary";
import {useShelfScroll} from "./useShelfScroll";
import MinuteClock from "./MinuteClock";
import {inShelf,replaceGames,switchGame} from "./gameShelfLayout";
import ShortcutArtwork from "./ShortcutArtwork";
import ShortcutOptions from "./ShortcutOptions";
import {readSlide,useImageUrl,useSceneImages} from "./sceneImages";
import "./gameShelf.css";

function Poster({image,card,snapshot}:{image?:Blob;card:Card;snapshot:Snapshot}){
  const src=useImageUrl(image);
  const host=useRef<HTMLSpanElement>(null);
  const [inView,set]=useState(false);
  useEffect(()=>{
    const node=host.current;
    if(!node)return;
    const observer=new IntersectionObserver(([entry])=>{
      if(entry.isIntersecting){set(true);observer.disconnect();}
    },{root:node.closest(".gs-line"),rootMargin:"0px 65%"});
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  if(!inView)return <span ref={host} className="gs-pending"/>;
  return src?<img src={src} alt="" className="dw-game-cover" draggable={false}/>:<ShortcutArtwork card={card} snapshot={snapshot}/>;
}
export default function GameShelf({page,snapshot,busy,onMove,onOpen,companion,motion,visible}:{
  companion?:DesktopPage;motion:boolean;visible:boolean;
  page:DesktopPage;snapshot:Snapshot;busy:boolean;onMove:(page:DesktopPage)=>void;onOpen:(card:Card)=>void
}){
  const games=page.cards.filter(inShelf);
  const all=snapshot.catalog.shortcuts;
  const [pick,picking]=useState<string[]>();
  const [search,query]=useState("");
  const [filter,find]=useState("");
  const {prefs,pin,setManual}=useGameLibrary(snapshot.scope);
  const seeds=initialFavorites(snapshot.layout.pages);
  const library=new Map(all?.map(entry=>[entry.id,entry]));
  const sorted=orderGames(games,prefs,seeds,all?library:undefined);
  const entries=sorted.filter(c=>!filter.trim()||library.get(c.resource_id!)?.title.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const {ref,range,move,keys,reveal}=useShelfScroll(entries.length,motion&&!snapshot.low_memory);
  const rail=companion?.cards.filter(c=>c.resource_id&&(c.kind==="application"||c.kind==="game")&&!games.some(g=>g.resource_id===c.resource_id))
    .sort((a,b)=>a.y-b.y||a.x-b.x);
  const [warning,warn]=useState("");
  const [more,edit]=useState<string>();
  const [hint,note]=useState("");
  const key=games.find(c=>c.id===more)?.resource_id;
  const {items,loading,writing,change,error,retry}=useSceneImages(snapshot.scope,page.id);
  const file=useRef<HTMLInputElement>(null);
  const matches=all?.filter(entry=>entry.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[];
  const blocked=busy||writing;
  const current=sorted.findIndex(c=>c.id===more);
  const order=entries.map(g=>g.id).join(",");
  useLayoutEffect(()=>{reveal(more);},[order,filter,reveal]);
  function shift(step:number){
    if(!more)return;
    let i=0;
    const shown={...page,cards:page.cards.map(c=>inShelf(c)?sorted[i++]:c)};
    if(!prefs.manual&&!setManual(true)){warn("无法保存排序偏好。");return;}
    onMove(switchGame(shown,more,step));
  }
  function canShift(step:number){
    const other=sorted[current+step];
    return !!other&&!!prefs.items[other.resource_id!]?.pinned===!!prefs.items[key!]?.pinned;
  }
  function manage(){
    picking([...new Set(games.map(c=>c.resource_id!))]);
    query("");note("");
  }
  function save(){
    if(!pick)return;
    try{
      const next=replaceGames(page,pick);
      find("");
      onMove(next);
      picking(undefined);edit(undefined);
    }catch(e){note(String(e));}
  }
  async function cover(id:string,source?:File){
    await change(async()=>{
      const rest=items.filter(item=>item.id!==id);
      return source?[...rest,await readSlide(source,id)]:rest;
    });
  }
  return <section className="media-glass gs-wall" data-desktop-region="" aria-label="游戏封面墙">
    <header className="media-head">
      <h2><Gamepad2/>{companion?.name??"游戏架"}</h2>
      <span className="media-muted">{games.length?games.length+" 款":""}</span>
      {games.length>0&&<label className="gs-search">
        <Search size={15}/><input aria-label="筛选游戏" placeholder="查找游戏" value={filter}
          onChange={e=>{find(e.target.value);edit(undefined);}} onKeyDown={e=>{if(e.key==="Escape"){find("");e.stopPropagation();}}}/>
        {filter&&<button type="button" aria-label="清空筛选" onClick={()=>find("")}><X size={15}/></button>}
      </label>}
      <div className="media-actions">
        {games.length>0&&<label className="gs-order" title="星标置顶。常玩排序参考 Steam 总时长、近两周时长和忆涟中的成功启动次数。">
          <ArrowDownWideNarrow/><select aria-label="游戏排序" value={prefs.manual?"manual":"frequent"}
            onChange={event=>{edit(undefined);warn(setManual(event.target.value==="manual")?"":"无法保存排序偏好。");reveal();}}>
            <option value="frequent">常玩优先</option><option value="manual">自定义顺序</option>
          </select>
        </label>}
        <button type="button" className="media-primary" title="管理游戏" disabled={blocked} onClick={manage}><Plus/>管理游戏</button>
      </div>
    </header>
    {warning&&<button type="button" className="media-feedback" onClick={()=>warn("")}>{warning} ×</button>}
    {error&&<p className="media-feedback" role="alert">{error}{loading&&<button onClick={retry}>重试</button>}</p>}
    <input hidden type="file" aria-label="选择游戏封面" accept="image/jpeg,image/png,image/webp,image/avif" ref={file}
      onChange={event=>{const f=event.target.files?.[0];event.target.value="";if(key&&f)void cover(key,f);}}/>
    {games.length>0&&!entries.length?<div className="gs-welcome"><strong>没有匹配的游戏</strong><button type="button" className="media-primary" onClick={()=>find("")}>查看全部</button></div>:!entries.length?<div className="gs-welcome">
      <div aria-hidden="true"><i/><i><Gamepad2/></i><i/></div>
      <strong>把喜欢的游戏放上桌面</strong>
      <span>从快捷方式中选择，优先显示本地 Steam 封面。</span>
      <button type="button" className="media-primary" disabled={blocked} onClick={manage}>选择游戏</button>
    </div>:<div className="gs-line" ref={ref} data-count={entries.length} onKeyDown={keys}>
      {entries.map((card,i)=>{
        const entry=library.get(card.resource_id!);
        const title=entry?.title??(all?"原快捷方式不可用":"正在读取");
        const image=items.find(item=>item.id===card.resource_id)?.image;
        const record=prefs.items[card.resource_id!];
        const pinned=!!record?.pinned;
        const usage=usageLabel(entry?.playtime,record?.count);
        const index=games.indexOf(card);
        return <article key={card.id} data-id={card.id} data-hue={index%5} data-edit={more===card.id} data-edge={i+1===range.first?"first":i+1===range.last?"last":undefined}>
          <div className="gs-poster">
          <button type="button" className="gs-launch" disabled={!entry||blocked} aria-label={"启动 "+title+(entry?.playtime?.minutes?"，"+usage:"")} onClick={()=>onOpen(card)}>
            <Poster card={card} snapshot={snapshot} image={image}/>
            {usage&&<small className="gs-frequent">{usage}</small>}
            <strong>{title}</strong>
            {entry&&<span><Play size={15} fill="currentColor"/> 启动</span>}
          </button>
          <button type="button" className="gs-pin" aria-label={(pinned?"取消置顶 ":"置顶 ")+title} aria-pressed={pinned} disabled={blocked}
            title={pinned?"取消置顶":"置顶"} onClick={()=>{edit(undefined);warn(pin(card.resource_id!)?"":"无法保存置顶状态。");reveal();}}>
            <Star size={17} fill={pinned?"currentColor":"none"}/>
          </button>
          <button type="button" aria-label={"设置封面 "+title} aria-expanded={more===card.id} className="gs-settings" disabled={blocked}
            onClick={()=>edit(more===card.id?undefined:card.id)}><Settings2 size={17}/></button>
          </div>
        </article>;
      })}
    </div>}
    {entries.length>0&&<footer className="media-foot">
      {key?<div className="media-actions gs-edit">
        <span>{library.get(key)?.title}</span>
        {!filter&&<><button type="button" disabled={blocked||!canShift(-1)} title="前移并使用自定义顺序" aria-label="前移游戏" onClick={()=>shift(-1)}><ArrowLeft/></button>
          <button type="button" disabled={blocked||!canShift(1)} title="后移并使用自定义顺序" aria-label="后移游戏" onClick={()=>shift(1)}><ArrowRight/></button></>}
        {items.some(t=>t.id===key)&&<button type="button" title="恢复默认封面" aria-label="恢复默认封面" disabled={loading||blocked} onClick={()=>void cover(key)}><RotateCcw/></button>}
        <button type="button" className="media-cover-change" title="更换封面" disabled={loading||blocked} onClick={()=>file.current?.click()}><ImagePlus/>更换封面</button>
        <button type="button" aria-label="关闭游戏设置" onClick={()=>edit(undefined)}><X/></button>
      </div>:<span className="gs-usage">{range.next||range.prev?"滚轮浏览 · 方向键选择 · 星标置顶":"点击封面启动 · 星标置顶"}</span>}
      {(range.prev||range.next)&&<div className="media-actions gs-arrows">
        <button type="button" aria-label="上一组游戏" disabled={!range.prev} onClick={()=>{edit(undefined);move(-1);}}><ChevronLeft/></button>
        <span>{range.first}–{range.last} / {entries.length}</span>
        <button type="button" aria-label="下一组游戏" disabled={!range.next} onClick={()=>{edit(undefined);move(1);}}><ChevronRight/></button>
      </div>}
    </footer>}
    {companion&&<div className="gs-companion">
      {companion.cards.some(c=>c.kind==="clock")&&<MinuteClock visible={visible}/>}
      <div className="gs-rail" role="group" aria-label="游戏页快捷方式">
        {rail?.map(c=>{
          const entry=library.get(c.resource_id!);
          const title=entry?.title??"原快捷方式不可用";
          return <button type="button" key={c.id} title={title} aria-label={"打开"+title} disabled={!entry||blocked} onClick={()=>onOpen(c)}>
            <ShortcutArtwork card={c} snapshot={snapshot}/><span>{title}</span>
          </button>;
        })}
      </div>
    </div>}
    {pick&&<Modal open title="管理游戏" layout="editor" onClose={()=>picking(undefined)} footer={<>
      <span className="mr-auto">已选 {pick.length} 项</span>
      <Button variant="secondary" onClick={()=>picking(undefined)}>取消</Button>
      <Button disabled={blocked||!all} onClick={save}>保存游戏架</Button>
    </>}>
      <div className="dw-fields">
        <Input label="查找游戏或应用" value={search} onChange={e=>query(e.target.value)} placeholder="按快捷方式名称查找"/>
        <small>取消勾选仅从游戏架移除，原快捷方式会保留。</small>
        {hint&&<p role="alert">{hint}</p>}
        {!all&&<p role="status">正在读取快捷方式…</p>}
        {all&&pick.some(id=>!all.some(entry=>entry.id===id))&&<button type="button" onClick={()=>picking(pick.filter(id=>all.some(entry=>entry.id===id)))}>移除已失效的快捷方式</button>}
        <ShortcutOptions scope={snapshot.scope} entries={matches} capacity={MAX_CARDS_PER_PAGE-page.cards.length+games.length} selected={pick} onChange={picking}/>
        {all&&!matches.length&&<p>{all.length?"没有匹配的快捷方式":"暂未发现快捷方式，可先将游戏快捷方式放到 Windows 桌面。"}</p>}
      </div>
    </Modal>}
  </section>;
}
