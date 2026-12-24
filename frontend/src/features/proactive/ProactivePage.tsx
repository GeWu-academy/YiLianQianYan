import ActivityFeed from "./ActivityFeed";
import {useCallback,useEffect,useRef,useState} from "react";
import {useNavigate,useSearchParams} from "react-router-dom";
import {Activity as Pulse, BellOff,BookOpen,Check,CirclePause,FolderOpen,Heart,MessageCircle,Orbit,Play,Plus,RefreshCw,Search,SlidersHorizontal,Sparkles,SquarePen,Waypoints,ChevronRight} from "lucide-react";
import PageShell from "../../components/layout/PageShell";
import {Button,EmptyState,ErrorState,SearchField,Spinner,Modal,showToast} from "../../components/ui";
import {getProactive,updateProactive,type Goal,type Snapshot,type ProactiveInput} from "../../api/proactive";
import {listWorkspaces,type Workspace} from "../../api/workspaces";
import {CreateDialog,SettingsDialog,DetailDialog} from "./Dialogs";
import {type Filter,filters,selectGoals,states,timeline,sourceName,when} from "./presentation";
import "./proactive.css";

const activity={idle:"电脑空闲",busy:"使用中",quiet:"安静时段",unknown:"已开启"};
const icons:Record<string,typeof Pulse>={manual:SquarePen,conversation:MessageCircle,project:Waypoints,habit:Orbit,
  interest:Heart,files:FolderOpen,research:Search,review:RefreshCw,software:Pulse};
type Panel="create"|"settings"|"enable"|null;

function GoalRow({goal,open,space}:{goal:Goal;open:()=>void;space?:string}) {
  const Icon=icons[goal.kind]??Sparkles;
  return <button type="button" className="pa-row" onClick={open}>
    <span className="pa-symbol" data-kind={goal.kind}><Icon size={19}/></span>
    <span className="pa-summary">
      <span className="pa-meta"><span>{sourceName(goal.kind)}</span>
        {space && <span>{space}</span>}<time>{when(goal.updated_at)}</time>
        {goal.muted && <span className="pa-muted"><BellOff size={13}/>已静音</span>}</span>
      <strong>{goal.title}</strong>
      <span className="pa-summary-text">{goal.review||goal.action||goal.next||goal.evidence}</span>
    </span>
    <span className="pa-state" data-status={goal.status}>{states[goal.status]}</span>
    <ChevronRight className="pa-chevron" size={16}/>
  </button>;
}

export default function ProactivePage(){
  const navigate=useNavigate();
  const [params,setParams]=useSearchParams();
  const id=params.get("goal");
  const [data,setData]=useState<Snapshot>();
  const [spaces,setSpaces]=useState<Workspace[]>([]);
  const [spaceError,setSpaceError]=useState("");
  const [panel,setPanel]=useState<Panel>(()=>params.get("settings")==="1" && !id ? "settings":null);
  const [filter,setFilter]=useState<Filter>("active"),[feed,showFeed]=useState(true);
  const [search,setSearch]=useState("");
  const [readError,setReadError]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState<ProactiveInput["action"]>();
  const sequence=useRef(0),pending=useRef(false),alive=useRef(false);
  const goal=data?.goals.find(g=>g.id===id);
  const settings=data?.settings;
  const disabled=!settings?.enabled||settings.paused;
  const active=data?.goals.filter(g=>g.status!=="stopped"&&g.status!=="done")??[];
  const waiting=active.filter(g=>g.status==="waiting").length;
  const rows=selectGoals(data?.goals??[],filter,search);
  const days=timeline(data?.events??[],search);
  const list=useRef<HTMLDivElement>(null);
  const read=useCallback(async()=>{
    if(pending.current)return;
    const ticket=++sequence.current;
    try{
      const next=await getProactive();
      if(alive.current&&ticket===sequence.current){setData(next);setReadError("");}
    }catch(e){if(alive.current&&ticket===sequence.current)setReadError(String(e instanceof Error?e.message:e));}
  },[]);
  useEffect(()=>{
    alive.current=true;
    let ignore=false;
    void read();
    void listWorkspaces().then(reply=>{
      if(ignore)return;
      if(reply.ok)setSpaces(reply.data.filter(w=>w.status==="active"));
      else setSpaceError(reply.error);
    }).catch(e=>{if(!ignore)setSpaceError(String(e));});
    const refresh=()=>{if(!document.hidden&&!pending.current)void read();};
    window.addEventListener("proactive:changed",refresh);
    window.addEventListener("focus",refresh);
    const timer=window.setInterval(refresh,10000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{
      alive.current=false;ignore=true;sequence.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",refresh);
      window.removeEventListener("proactive:changed",refresh);
      window.removeEventListener("focus",refresh);
    };
  },[read]);
  useEffect(()=>{list.current?.scrollTo(0,0);},[filter,search,feed]);
  function showGoal(value:string|null) {
    const copy=new URLSearchParams(params);
    if(value)copy.set("goal",value);else copy.delete("goal");
    setParams(copy,{replace:true,preventScrollReset:true});
    setPanel(null);setError("");
  }
  function close(){
    if(id)showGoal(null);
    else {
      setPanel(null);setError("");
      if (params.has("settings")) {
        const copy=new URLSearchParams(params);copy.delete("settings");
        setParams(copy,{replace:true,preventScrollReset:true});
      }
    }
  }
  async function submit(input:ProactiveInput) {
    if(pending.current)return;
    pending.current=true;sequence.current++;setError("");setBusy(input.action);
    try{
      const next=await updateProactive(input);
      if(!alive.current)return;
      setData(next);setReadError("");
      if(input.action==="chat"){
        const chat=next.goals.find(g=>g.id===input.id)?.conversation_id;
        if(chat)navigate("/chat/"+encodeURIComponent(chat));
        else setError("未取得目标对话，请刷新后核对。");
      }else if(input.action==="configure"){
        close();showToast("已保存主动设置","success");
      }else if(input.action==="create"){
        const created=next.goals.find(g=>g.kind==="manual"&&g.title===input.title&&!data?.goals.some(old=>old.id===g.id));
        showFeed(false);setFilter("active");setSearch("");showGoal(created?.id??null);showToast("已记录跟进目标","success");
      }else if(input.action==="scan"){
        showFeed(false);setFilter("active");setSearch("");showToast("已完成本地检查","success");
      }else if(input.action==="delegate"){
        if(!next.goals.find(g=>g.id===input.id)?.automation_id){setError("暂未确认委托，请到时间任务核对。");return;}
        close();showToast("已建立定时委托","success");
      }else if(input.action==="feedback"){
        close();showToast("已记录更正","success");
      }
    }catch(e){if(alive.current)setError(String(e instanceof Error?e.message:e));}
    finally{pending.current=false;if(alive.current)setBusy(undefined);}
  }
  function open(panel:Panel){setError("");setPanel(panel);}
  const common={busy:!!busy,error,close,submit,workspaces:spaces};
  return <PageShell title="动态" variant="workspace" className="pa-page" headerClassName="pa-header"
    actions={<>
      {settings && <Button variant="secondary" size="sm" title="主动设置" aria-label="主动设置" onClick={()=>open("settings")} disabled={!!busy}>
        <SlidersHorizontal size={15}/><span>主动设置</span>
      </Button>}
      <Button size="sm" onClick={()=>open("create")} disabled={!data||!!busy}><Plus size={16}/>交给小涟</Button>
    </>}>
    {readError && !data ? <ErrorState title="动态读取失败" description={readError} onRetry={()=>void read()}/>:
      !data || !settings ? <div className="pa-loading" role="status"><Spinner/>正在读取动态…</div>:
      <div className="pa-board">
        <div className="pa-status">
          <div className="pa-avatar"><img src="/favicon.png" alt="" width={46} height={46}/></div>
          <div className="pa-intro">
            <h2>{!settings.enabled?"让小涟帮你留意":settings.paused?"主动工作已暂停":waiting?waiting+" 件事需要你回应":active.length?"小涟正在跟进 "+active.length+" 件事":"小涟正在留意新变化"}</h2>
            <div className="pa-meta">
              {!settings.enabled?"开启后，从已允许的来源发现值得跟进的事。":settings.paused?"暂停自动检查和复盘，已有记录仍可查看。":<>
                <span>{activity[data.activity]}</span>
                <span>{data.last_checked_at?"上次检查 "+when(data.last_checked_at):"尚未检查"}</span>
                <span>今日自动复盘 {data.used_today}/{settings.daily_limit} 次</span>
              </>}
            </div>
          </div>
          <div className="pa-controls">
            {!disabled && <Button size="sm" variant="ghost" title="立即检查" aria-label="立即检查" loading={busy==="scan"}
              disabled={!!busy} onClick={()=>void submit({action:"scan"})}><RefreshCw size={15}/><span>立即检查</span></Button>}
            {settings.enabled?<Button size="sm" variant="secondary" disabled={!!busy} onClick={()=>void submit({action:settings.paused?"resume":"pause"})}>
              {settings.paused?<Play size={15}/>:<CirclePause size={15}/>}{settings.paused?"恢复跟进":"暂停全部"}</Button>
              :<Button size="sm" disabled={!!busy} onClick={()=>open("enable")}>开启主动助手</Button>}
          </div>
        </div>
        {(readError||(!panel&&!id&&error))&&<div role="alert" className="pa-issue">{readError||error}
          <Button size="sm" disabled={!!busy} variant="ghost" onClick={()=>{setError("");void read();}}>刷新核对</Button></div>}
        <div className="pa-toolbar">
          <div role="group" aria-label="动态分类"><button type="button" aria-pressed={feed} onClick={()=>showFeed(true)}>全部动态</button>{(Object.keys(filters) as Filter[]).map(f=>
            <button key={f} type="button" aria-pressed={!feed&&filter===f} onClick={()=>{showFeed(false);setFilter(f)}}>{f==="diary"&&<BookOpen size={14}/>}{filters[f]}</button>)}</div>
          <div className="pa-search"><SearchField value={search} onChange={setSearch} placeholder={feed?"搜索动态":filter==="diary"?"搜索日记":"搜索跟进事项"} aria-label="搜索动态" size="sm"/></div>
        </div>
        <div className={feed?"pa-list life-list":"pa-list"} ref={list} tabIndex={0} role="region" aria-label={feed?"全部动态":filters[filter]}>
          {feed?<ActivityFeed events={data.events} goals={data.goals} search={search} open={id=>showGoal(id)}/>:(filter==="diary"?days.length:rows.length)===0?
            <EmptyState variant={search.trim()?"search":"default"}
              title={search.trim()?"未找到匹配的动态":({active:"暂时没有跟进中的事项",waiting:"没有需要你回应的事",closed:"暂无已结束的事项",diary:"还没有日记"})[filter]}
              description={search.trim()?"换个词试试，或清空搜索。":filter==="active"?"用一句话告诉小涟你想持续关注什么。":filter==="diary"?"有了跟进记录，小涟会按日期整理在这里。":undefined}
              action={search.trim()?<Button size="sm" variant="secondary" onClick={()=>setSearch("")}>清空搜索</Button>:undefined}/>:
            filter==="diary"?days.map(([day,entries])=><section className="pa-day" key={day}>
              <h3>{day}</h3>{entries.map(event=>{
                const linked=data.goals.some(g=>g.id===event.goal_id);
                return <button type="button" key={event.id} className="pa-entry" disabled={!linked} onClick={()=>showGoal(event.goal_id)}>
                  <time>{when(event.at,true)}</time><span><strong>{event.title}</strong><span>{event.summary}</span></span>
                  {linked?<ChevronRight size={15}/>:<Check size={15}/>}
                </button>;
              })}
            </section>):rows.map(item=><GoalRow key={item.id} goal={item} open={()=>showGoal(item.id)} space={spaces.find(w=>w.id===item.workspace_id)?.name}/>)}
        </div>
      </div>}
    {(panel==="settings"||panel==="enable")&&settings&&<SettingsDialog {...common} settings={panel==="enable"?{...settings,enabled:true,paused:false}:settings}/>}
    {panel==="create"&&<CreateDialog {...common} spaceError={spaceError}/>}
    {id&&data&&(goal?<DetailDialog {...common} key={goal.id} goal={goal} go={route=>navigate(route)} paused={disabled}
      events={data.events.filter(event=>event.goal_id===id).sort((a,b)=>b.at-a.at)}/>:
      <Modal open title="跟进详情" onClose={close}><p>这件事已不可用，请返回动态查看。</p></Modal>)}
  </PageShell>;
}
