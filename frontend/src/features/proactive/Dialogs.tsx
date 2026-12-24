import {useState} from "react";
import {ArrowUpRight,Bell,BellOff,Check,ChevronRight,Clock3,Eye,MessagesSquare,NotebookPen,PauseCircle,RefreshCw,RotateCcw,Sparkles} from "lucide-react";
import type {Activity,Goal,GoalAction,ProactiveInput,Settings} from "../../api/proactive";
import type {Workspace} from "../../api/workspaces";
import {Button,Input,Modal,Select,Textarea} from "../../components/ui";
import {ended,localRoute,sourceName,sourceNames,states,when} from "./presentation";

type Common = {
  busy:boolean;
  error:string;
  close:()=>void;
  submit:(input:ProactiveInput)=>void;
  workspaces:Workspace[];
};
const hourOptions=Array.from({length:24},(_,hour)=>({value:String(hour),label:String(hour).padStart(2,"0")+":00"}));
function Issue({error}:{error:string}) {
  return error?<p className="pa-issue" role="alert">{error}</p>:null;
}

export function SettingsDialog({settings,busy,error,close,submit}:Common & {settings:Settings}) {
  const [draft,set]=useState(settings);
  const change=(patch:Partial<Settings>)=>set(current=>({...current,...patch}));
  function toggle(key:"enabled"|"dialogue"|"idle_review"|"model_review",title:string,hint:string){
    return <label className="pa-option">
      <span><strong>{title}</strong><small>{hint}</small></span>
      <input type="checkbox" role="switch" aria-label={title} checked={draft[key]} onChange={e=>change({[key]:e.target.checked})}/>
    </label>;
  }
  return <Modal open size="lg" title="主动设置" className="pa-dialog pa-preferences" closeDisabled={busy} onClose={close}
    footer={<><Issue error={error}/><Button variant="secondary" disabled={busy} onClick={close}>取消</Button>
    <Button type="submit" form="pa-settings" loading={busy}>保存设置</Button></>}>
    <form id="pa-settings" onSubmit={e=>{e.preventDefault();submit({action:"configure",settings:draft});}}>
      <fieldset disabled={busy} className="pa-fields">
        <section className="pa-settings-section"><h4>交流方式</h4>
        {toggle("enabled","开启主动助手","小涟会在已允许的范围内发现事项，持续更新进展。")}
        {toggle("dialogue","主动交流","在新对话页留一个话题，空闲时把值得跟进的进展写进对话。选择陪伴风格，还能聊兴趣和今天的小收获。")}
        <Select label="交流风格" value={draft.tone} onChange={e=>change({tone:e.target.value as Settings["tone"]})}
          options={[{value:"balanced",label:"自然 · 主动接续上次的话题"},{value:"brief",label:"简洁 · 直接说重点"},{value:"companion",label:"陪伴 · 也聊兴趣和日常"}]}/>
        </section>
        <section className="pa-settings-section"><h4>关注哪些事</h4><p>只使用已接入的来源。选择软件监管不会自动开启软件读取许可。</p>
          <div className="pa-sources">{Object.entries(sourceNames).map(([kind,name])=>
            <label key={kind}><input type="checkbox" checked={draft.sources.includes(kind)}
              onChange={e=>change({sources:e.target.checked?[...draft.sources,kind]:draft.sources.filter(s=>s!==kind)})}/>{name}</label>)}</div>
        </section>
        <section className="pa-settings-section"><h4>复盘安排</h4>
        {toggle("idle_review","空闲时复盘","空闲时回顾还没解决的事项。手动复盘不占用自动次数。")}
        <div className="pa-grid">
          <Input type="number" label="空闲多久后开始（分钟）" min={1} max={120} required defaultValue={draft.idle_minutes}
            onChange={e=>change({idle_minutes:e.target.valueAsNumber})}/>
          <Input type="number" label="每天自动复盘上限（次）" min={1} max={12} required defaultValue={draft.daily_limit}
            onChange={e=>change({daily_limit:e.target.valueAsNumber})}/>
        </div>
        {toggle("model_review","空闲复盘时使用模型","开启后会把事项摘要发给已配置的模型，可能产生费用。关闭时仅使用本地复盘。")}
        </section>
        <section className="pa-settings-section"><h4>安静时段</h4><p>按本地时间计算，可跨越午夜。起止时间相同即关闭。</p>
          <div className="pa-grid"><Select label="开始" value={String(draft.quiet_start)} options={hourOptions}
            onChange={e=>change({quiet_start:Number(e.target.value)})}/>
          <Select label="结束" value={String(draft.quiet_end)} options={hourOptions}
            onChange={e=>change({quiet_end:Number(e.target.value)})}/></div>
        </section>
      </fieldset>
    </form>
  </Modal>;
}

export function CreateDialog({busy,error,close,submit,workspaces,spaceError,source}:Common & {
  spaceError:string;
  source?: {title:string; workspaceId:string; enabled:boolean};
}) {
  const [title,setTitle]=useState(source?.title ?? "");
  const [space,setSpace]=useState(source?.workspaceId ?? "");
  return <Modal open title="交给小涟" size="lg" layout={source?"compact":"editor"} className={source?"pa-dialog pa-chat-follow":"pa-dialog"} onClose={close} closeDisabled={busy}
    footer={<><Issue error={error}/><Button variant="secondary" disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" form="pa-create" loading={busy} disabled={!title.trim()}>开始跟进</Button></>}>
    <form id="pa-create" onSubmit={e=>{e.preventDefault(); if(title.trim())submit({action:"create",title:title.trim(),workspace_id:space||undefined});}}>
      <fieldset disabled={busy} className="pa-fields">
        <Textarea label="想让小涟留意什么？" rows={4} maxLength={500} required value={title} onChange={e=>setTitle(e.target.value)}
          placeholder="比如，持续检查比赛材料有没有遗漏，缺少签字页时告诉我。"/>
        {source ? <p className="pa-origin">关联空间 <strong>{workspaces[0]?.name ?? "个人 · 不关联空间"}</strong></p> :
        <Select label="关联空间" options={[{value:"",label:"个人 · 不关联空间"},...workspaces.map(w=>({value:w.id,label:w.name}))]}
          value={space} onChange={e=>setSpace(e.target.value)}/>}
        {spaceError && <Issue error={"空间列表未载入。"+spaceError}/>}
        {source ? <p>确认后将保存上面的目标和原消息链接，沿用对话所属空间。{source.enabled ? "小涟会按主动设置跟进。" : "主动助手未开启或已暂停，当前只记录目标。"}不会自动创建定时任务。</p>
          : <p>先记下目标和跟进记录。需要定期检查项目文件时，关联空间后可在详情中选择「委托执行」。</p>}
      </fieldset>
    </form>
  </Modal>;
}

export function DetailDialog({goal,events,busy,error,close,submit,workspaces,go,paused}:Common & {
  goal:Goal;events:Activity[];go:(route:string)=>void;paused:boolean
}) {
  const [mode,change]=useState<"detail"|"feedback"|"delegate">("detail");
  const [note,write]=useState("");
  const space=workspaces.find(w=>w.id===goal.workspace_id);
  const source=localRoute(goal.route);
  const action=(action:GoalAction)=>submit({action,id:goal.id});
  const closed=ended(goal);
  const message=goal.conversation_id;
  return <Modal open title={{detail:"跟进详情",feedback:"更正判断",delegate:"委托执行"}[mode]} size="lg"
    className="pa-dialog" closeDisabled={busy} onClose={close}
    footer={<><Issue error={error}/>
      {mode==="detail"?<>
        {closed ? <Button disabled={busy} onClick={()=>action("reopen")}><RotateCcw size={15}/>重新跟进</Button>:
          <Button variant="secondary" disabled={busy} onClick={()=>action("done")}><Check size={15}/>标为完成</Button>}
        <Button disabled={busy||(!message&&closed)} variant={closed?"secondary":"primary"}
          onClick={()=>message?go("/chat/"+encodeURIComponent(message)):action("chat")}><MessagesSquare size={15}/>{message?"继续对话":"与小涟聊聊"}</Button>
      </>:<>
        <Button variant="secondary" disabled={busy} onClick={()=>change("detail")}>返回详情</Button>
        {mode==="delegate"?<Button loading={busy} disabled={paused||closed||!!goal.automation_id} onClick={()=>action("delegate")}>确认委托</Button>:
          <Button loading={busy} disabled={!note.trim()||closed} onClick={()=>submit({action:"feedback",id:goal.id,note:note.trim()})}>提交更正</Button>}
      </>}
    </>}>
    <div className="pa-fields">
      {paused && !closed && <p>主动工作尚未开启或已暂停。回到动态开启后，可复盘或安排定时委托。</p>}
      <section>
        <div className="pa-meta"><span className="pa-state" data-status={goal.status}>{states[goal.status]}</span>{sourceName(goal.kind)}
          {goal.workspace_id && <span>{space?.name??"已关联空间"}</span>}</div>
        <h4 className="pa-title">{goal.title}</h4>
      </section>
      {mode==="feedback" ? <Textarea label="哪里需要调整？" rows={5} maxLength={500} value={note} disabled={busy} onChange={e=>write(e.target.value)}
        placeholder="告诉小涟实际情况，或补充下一次应该核对的内容。"/> :
      mode==="delegate" ? <section className="pa-highlight">
        <h4>北京时间每天 09:00，最多执行 3 轮</h4>
        <p>空间需要绑定工作目录。将新建一项定时个人助手任务，使用已配置模型，只读查询当前项目目录并生成报告。不会修改项目文件或代发消息。</p>
        <p>模型可能接收相关项目内容并产生费用。在「时间任务」中可以查看和停止这份委托。</p>
      </section> : <>
        <section className="pa-highlight">
          <h4><Sparkles size={16}/>小涟的判断</h4>
          <p>{goal.action||"还没有形成判断。"}</p>
          {goal.review && goal.review!==goal.action && <><h4>最近复盘</h4><p>{goal.review}</p></>}
          {!closed && goal.next && <><h4>下一步</h4><p>{goal.next}</p></>}
        </section>
        <section><h4><Eye size={16}/>判断依据</h4><p>{goal.evidence||"暂无补充依据。"}</p>
          {source && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>go(source)}>查看来源<ArrowUpRight size={14}/></Button>}
        </section>
        {goal.automation_id && <section><Button variant="secondary" size="sm" disabled={busy} onClick={()=>go("/automations")}>查看执行<ChevronRight size={14}/></Button>
          <p>{closed?"此目标已结束，重新跟进不会恢复旧委托。":"标为完成或停止跟进时，也会停止关联的定时委托。"}</p></section>}
        {!closed && <section>
          <div className="pa-tools">
            <Button disabled={busy||paused} variant="secondary" size="sm" onClick={()=>action("review")}><RefreshCw size={14}/>立即复盘</Button>
            {goal.workspace_id&&!goal.automation_id&&<Button disabled={busy||paused} variant="secondary" size="sm" onClick={()=>change("delegate")}><Clock3 size={14}/>委托执行</Button>}
            <Button disabled={busy} variant="secondary" size="sm" onClick={()=>change("feedback")}><NotebookPen size={14}/>更正</Button>
            <Button disabled={busy} variant="ghost" size="sm" onClick={()=>action(goal.muted?"unmute":"mute")}>
              {goal.muted?<Bell size={14}/>:<BellOff size={14}/>}{goal.muted?"恢复提醒":"静音"}</Button>
            <Button disabled={busy} size="sm" variant="ghost" onClick={()=>action("stop")}><PauseCircle size={14}/>停止跟进</Button>
          </div>
          <p>{goal.muted?"当前已静音，仍会跟进。":"静音只关提醒。停止跟进后可从「已结束」中恢复。"}</p>
        </section>}
        <section><h4>跟进记录</h4>
          {events.map(event=><div className="pa-log" key={event.id}><time>{when(event.at)}</time><span>{event.summary||event.title}</span></div>)}
          {!events.some(e=>e.kind==="created") && <div className="pa-log"><time>{when(goal.created_at)}</time><span>首次记录</span></div>}
        </section>
      </>}
    </div>
  </Modal>;
}
