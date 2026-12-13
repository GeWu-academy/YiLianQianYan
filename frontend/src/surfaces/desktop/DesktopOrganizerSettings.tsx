import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, ConfirmDialog, Input } from "../../components/ui";
import "./desktopOrganizer.css";

type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };
type Kind = "app" | "document" | "image" | "media" | "other" | "shell";
type Icon = { id: string; title: string; category: Kind; screen: Point; view: Point };
type SortColumn = { format_id: string; property_id: number; direction: number };
const shellColumnNames: Record<number, string> = { 10: "名称", 4: "类型", 14: "修改时间", 12: "大小" };
function sortDescription(columns: SortColumn[] | undefined) {
  if (!columns) return "未读到排序列";
  if (columns.length === 0) return "Windows 默认顺序";
  return columns.map(column => {
    const name = column.format_id === "b725f130-47ef-101a-a5f1-02608c9eebac" && shellColumnNames[column.property_id];
    if (!name) return "Windows 自定义排序";
    return `${name}${column.direction === -1 ? "降序" : "升序"}`;
  }).join("、");
}
type View = {
  sort_columns?: SortColumn[];
  projection_valid: boolean; auto_arrange: boolean | null; snap_to_grid: boolean | null;
  monitors: { id: string; work_area: Bounds; dpi: number }[];
  spacing: Point; view_origin?: Point; reserved: Bounds[]; icons: Icon[];
};
type Snapshot = { id: string; captured_at: number; signature: string; view: View };
type SnapshotInfo = { id: string; captured_at: number; icon_count: number };
type Status = { enabled: boolean; captured_at: number | null; saved_icons: number | null; history: SnapshotInfo[]; native_apply: boolean; ai_plan: boolean; usage: boolean };
type Diff = { saved_at: number; view_changed: boolean; added: number; missing: number; moved: number;
  changes?: { title:string;before:Point|null;after:Point|null }[] };
type Proposal = {
  shell_sort?: { label: string; before: SortColumn[]; after: SortColumn[]; affected: number } | null;
  id: string; snapshot_id: string; signature: string; expires_at: number; moved: number; unchanged: number; warnings: string[]; blocked: boolean;
  entries: { id: string; title: string; before: Point; after: Point; reason: string }[];
};
type Operation = {
  id: string; proposal_id: string; status: string;
  receipt: null | { message?: string; verified?: number; unresolved?: number; source_snapshot_id?: string;
    items?: { id: string; title: string; actual: Point | null; target: Point; status: string }[] };
};
const operationLabels: Record<string, string> = {
  authorized: "已授权", applying: "执行中", succeeded: "已核验成功", partial: "部分成功",
  failed: "整理失败", uncertain: "结果未知", stale: "桌面已变化", cancelled: "已取消",
};
const itemLabels: Record<string, string> = { verified: "已到位", unchanged: "仍在原位", different: "位置不同", missing: "找不到图标" };
type Suggestion = { id:string;group:number;reason:string };
const groupNames = ["办公学习","开发工具","娱乐媒体","其他"];

const labels: Record<Kind,string> = {app:"应用",document:"文档",image:"图片",media:"媒体",other:"其他",shell:"系统图标"};
const stateLabel = (value: boolean | null) => value === null ? "未知" : value ? "开启" : "关闭";
const xy = (point: Point) => `${point.x}, ${point.y}`;

function Preview({ view, proposal, after, selected, protectedZones, onSelect, locked, manual, busy, onPlace }: {
  view: View; proposal: Proposal | null; after: boolean; selected: string; protectedZones: Bounds[]; onSelect: (id:string) => void;
  locked:string[];manual:Record<string,Point>;busy:boolean;onPlace:(id:string,point:Point)=>void;
}) {
  const surface=useRef<HTMLDivElement>(null);
  const pointer=useRef<{id:number;start:Point;original:Point} | undefined>(undefined);
  const [drag,setDrag]=useState<{id:string;point:Point}>();
  if (!view.projection_valid || !view.monitors.length) return null;
  const workAreas = view.monitors.map(m => m.work_area);
  const x = Math.min(...workAreas.map(area => area.x));
  const y = Math.min(...workAreas.map(area => area.y));
  const width = Math.max(...workAreas.map(area => area.x + area.width)) - x;
  const height = Math.max(...workAreas.map(area => area.y + area.height)) - y;
  const projection = ({x: px, y: py, width: w, height: h}: Bounds): CSSProperties => ({
    left: (px - x) / width * 100 + "%", top: (py - y) / height * 100 + "%",
    width: w / width * 100 + "%", height: h / height * 100 + "%",
  });
  const planned = new Map(proposal?.entries.map(entry => [entry.id, entry.after]) ?? []);
  function target(event:PointerEvent<HTMLButtonElement>) {
    const pending=pointer.current;
    const rect=surface.current?.getBoundingClientRect();
    if(!pending || pending.id!==event.pointerId || !rect) return;
    const dx=event.clientX-pending.start.x,dy=event.clientY-pending.start.y;
    if(Math.hypot(dx,dy)<4) return;
    const screen={x:Math.round(pending.original.x+dx*width/rect.width),y:Math.round(pending.original.y+dy*height/rect.height)};
    if(!view.snap_to_grid || !view.view_origin) return screen;
    const origin=view.view_origin;
    return {x:origin.x+Math.round((screen.x-origin.x)/view.spacing.x)*view.spacing.x,
      y:origin.y+Math.round((screen.y-origin.y)/view.spacing.y)*view.spacing.y};
  }
  return <div className="desktop-organizer-map" aria-label={after ? "候选排布预览" : "当前桌面预览"}
    ref={surface}
    style={{aspectRatio: `${width} / ${height}`}}>
    {view.monitors.map((monitor, index) => <div key={monitor.id} className="desktop-organizer-display" style={projection(monitor.work_area)}>
      <span>显示器 {index + 1} · {Math.round(monitor.dpi / 96 * 100)}%</span>
    </div>)}
    {[...view.reserved, ...protectedZones].map((area, index) => <div className="desktop-organizer-reserved"
      key={index} style={projection(area)} title={index < view.reserved.length ? "忆涟桌面卡片占用区" : "自定义保护区"}/>)}
    {after && proposal?.entries.filter(item=>xy(item.before)!==xy(item.after)).map(item=>
      <div key={item.id} className="desktop-organizer-origin" style={projection({...item.before,width:view.spacing.x,height:view.spacing.y})}/>)}
    {view.icons.map(icon => {
      const point = (drag?.id===icon.id && drag.point) || (after && planned.get(icon.id)) || (!proposal && manual[icon.id]) || icon.screen;
      const movable = !busy && !after && icon.category!=="shell" && !locked.includes(icon.id);
      return <button type="button" key={icon.id} aria-pressed={selected === icon.id}
        aria-label={`${icon.title}，坐标 ${xy(point)}`} title={icon.title} data-kind={icon.category}
        data-movable={movable} data-dragging={drag?.id===icon.id} className="desktop-organizer-icon"
        style={projection({...point,width:view.spacing.x,height:view.spacing.y})}
        onClick={() => onSelect(icon.id)}
        onPointerDown={event=>{
          if(!movable || event.button!==0 || !event.isPrimary) return;
          pointer.current={id:event.pointerId,start:{x:event.clientX,y:event.clientY},original:point};
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event=>{const next=target(event);if(next)setDrag({id:icon.id,point:next});}}
        onPointerUp={event=>{const next=target(event);pointer.current=undefined;setDrag(undefined);if(next)onPlace(icon.id,next);}}
        onLostPointerCapture={()=>{pointer.current=undefined;setDrag(undefined);}}>{icon.title}</button>;
    })}
  </div>;
}

export default function DesktopOrganizerSettings() {
  const [status,setStatus] = useState<Status>();
  const [snapshot,setSnapshot] = useState<Snapshot | null>(null);
  const [proposal,setProposal] = useState<Proposal | null>(null);
  const [diff,setDiff] = useState<Diff | null>(null);
  const [mode,setMode] = useState<"minimum_move" | "by_type" | "by_name" | "by_edge" | "by_usage">("minimum_move");
  const [after,setAfter] = useState(false);
  const [locked,setLocked] = useState<string[]>([]);
  const [manual,setManual] = useState<Record<string,Point>>({});
  const [protectedZones,setProtected] = useState<Bounds[]>([]);
  const [selected,setSelected] = useState("");
  const [targetX,setX] = useState("");
  const [targetY,setY] = useState("");
  const [zone,setZone] = useState({x:"",y:"",width:"",height:""});
  const [busy,setBusy] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const [baselineId,setBaselineId] = useState("");
  const [showOperations, setShowOperations] = useState(false);
  const [operations,setOperations] = useState<Operation[]>([]);
  const [suggestions,setSuggestions] = useState<Suggestion[]>([]);
  const [groups,setGroups] = useState<Record<string,number>>({});
  const [includeNames,setIncludeNames] = useState(false);
  const [confirmAi,setConfirmAi] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [iconSize,setIconSize] = useState<number | null>(null);

  const refreshStatus = async () => setStatus(await invoke<Status>("desktop_organizer_status"));
  useEffect(() => { void refreshStatus().catch(cause => setError(String(cause))); }, []);
  function clearPreview() {setProposal(null);setAfter(false);}
  async function action(run: () => Promise<void>) {
    setBusy(true);setError("");setNotice("");
    try {await run();} catch(cause) {setError(String(cause));} finally {setBusy(false);}
  }
  async function capture(compare = false) {
    const result=await invoke<Snapshot>("desktop_organizer_collect");
    setSnapshot(result);clearPreview();setDiff(null);setManual({});setSelected("");setSuggestions([]);setGroups({});
    setLocked(previous=>previous.filter(id=>result.view.icons.some(icon=>icon.id===id)));
    if (compare) setDiff(await invoke<Diff>("desktop_organizer_compare",{snapshotId:result.id,baselineId:baselineId || undefined}));
  }
  async function updateIconSize(size?: number) {
    let actual: number;
    try {
      actual = await invoke<number>("desktop_organizer_icon_size", size === undefined ? {} : {size,expected:iconSize});
    } catch (cause) {
      setIconSize(null);
      throw cause;
    }
    setIconSize(actual);
    if (size === undefined) return;
    setSnapshot(null); clearPreview(); setManual({}); setSelected(""); setDiff(null); setSuggestions([]); setGroups({});
    setNotice(`Windows 桌面图标已设为 ${actual} 像素。`);
    if (status?.enabled) await capture();
  }
  async function checkProposal() {
    if (!proposal) return;
    const fresh = await invoke<Snapshot>("desktop_organizer_collect");
    setSnapshot(fresh);
    if (fresh.signature !== proposal.signature || Date.now() > proposal.expires_at) {
      clearPreview();setManual({});setSelected("");
      setNotice("桌面状态已变化或预览已超时，请重新生成预览。");
      return;
    }
    setNotice("桌面状态与预览时一致。");
  }
  async function save() {
    if (!snapshot) return;
    await invoke("desktop_organizer_save",{snapshotId:snapshot.id});
    await refreshStatus();
    setNotice("已保存当前桌面快照。");
  }
  const history = status?.history ?? [];
  const activeBaseline = history.find(item => item.id === baselineId) ?? history[0];
  const autoArrange = snapshot?.view.auto_arrange === true;
  const sortStrategy = mode === "by_type" ? "by_type" : "by_name";
  function rulesFor(view: View) {
    if (view.auto_arrange) return { strategy: sortStrategy, locked: [], manual: {}, protected: [], suggested_groups: {} };
    return {strategy:mode,locked,manual,protected:protectedZones,suggested_groups:groups};
  }
  async function suggest() {
    if(!snapshot)return;
    const result=await invoke<Suggestion[]>("desktop_organizer_suggest",{snapshotId:snapshot.id,includeNames});
    setSuggestions(result);setGroups({});clearPreview();
  }
  async function exportSnapshot() {
    if (!activeBaseline) return;
    const exported = await invoke<Snapshot>("desktop_organizer_export",{snapshotId:activeBaseline.id});
    const url = URL.createObjectURL(new Blob([JSON.stringify(exported,null,2)],{type:"application/json"}));
    const link = document.createElement("a");
    link.href=url;link.download=`忆涟桌面快照-${activeBaseline.captured_at}.json`;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function restore(baseline: string) {
    const fresh = await invoke<Snapshot>("desktop_organizer_collect");
    setSnapshot(fresh);setDiff(null);setManual({});
    setProposal(await invoke<Proposal>("desktop_organizer_restore",{currentId:fresh.id,baselineId:baseline,rules:rulesFor(fresh.view)}));
    setAfter(true);
  }
  async function refreshOperations() {
    setOperations(await invoke<Operation[]>("desktop_organizer_operations"));
  }
  async function apply() {
    if (!proposal) return;
    const result = await invoke<{status:string}>("desktop_organizer_apply",{proposalId:proposal.id});
    setNotice(operationLabels[result.status] ?? result.status);
    if (result.status !== "cancelled") {clearPreview();setSnapshot(null);setDiff(null);}
    await refreshStatus();
    await refreshOperations();
    if (result.status !== "cancelled") setShowOperations(true);
  }
  function select(id: string) {
    const icon=snapshot?.view.icons.find(icon=>icon.id===id);
    if (!icon) return;
    setSelected(id);
    const point=manual[id] ?? icon.screen;
    setX(String(point.x));setY(String(point.y));
  }
  function addManual() {
    if (!selected || !targetX.trim() || !targetY.trim()) return;
    const x=Number(targetX),y=Number(targetY);
    if (!integer(x) || !integer(y)) {setError("请输入整数像素坐标。");return;}
    setManual(previous=>({...previous,[selected]:{x,y}}));clearPreview();setError("");
  }
  function place(id:string,point:Point) {
    setSelected(id);setX(String(point.x));setY(String(point.y));
    setManual(previous=>({...previous,[id]:point}));clearPreview();setError("");
  }
  function addZone() {
    const x=Number(zone.x),y=Number(zone.y),width=Number(zone.width),height=Number(zone.height);
    if (Object.values(zone).some(value=>!value.trim()) || ![x,y,width,height].every(integer) || width<=0 || height<=0) {
      setError("请输入保护区的整数坐标及正整数尺寸。");return;
    }
    setProtected(previous=>[...previous,{x,y,width,height}]);clearPreview();setError("");
  }
  const icon=snapshot?.view.icons.find(icon=>icon.id===selected);

  return <section className="desktop-organizer space-y-3" aria-label="桌面整理">
    <div className="desktop-organizer-icon-size" role="group" aria-label="Windows 图标大小">
      <span className="text-sm font-medium">Windows 图标大小</span>
      {iconSize !== null && <span className="text-xs text-[var(--text-secondary)]">{iconSize} 像素</span>}
      <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void action(()=>updateIconSize())}>
        {iconSize === null ? "读取大小" : "重新读取"}
      </Button>
      {iconSize !== null && <div className="flex flex-wrap gap-2">
        {([[32,"小图标"],[48,"中等图标"],[96,"大图标"]] as const).map(([size,label]) => (
          <Button key={size} size="sm" variant={iconSize === size ? "primary" : "secondary"}
            aria-pressed={iconSize === size} disabled={busy || iconSize === size}
            onClick={()=>void action(()=>updateIconSize(size))}>{label}</Button>
        ))}
      </div>}
    </div>
    <p className="text-sm text-[var(--text-secondary)]">读取桌面后，可以预览并应用排布。原文件保留在原目录。</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={status?.enabled ?? false}
      disabled={busy || !status} onChange={event => {
        const enabled=event.target.checked;
        void action(async()=>{await invoke("desktop_organizer_set_read",{enabled});setSnapshot(null);clearPreview();setDiff(null);await refreshStatus();});
      }} />允许本次读取 Explorer 桌面图标</label>
    {!status && !error && <p role="status" className="text-sm">正在读取整理设置…</p>}
    {error && <p className="text-sm text-[var(--danger)]" role="alert">{error}</p>}
    {notice && <p className="text-sm" role="status">{notice}</p>}
    {!autoArrange && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" checked={status?.ai_plan ?? false} disabled={busy || !status}
        onChange={event=>{const ai=event.target.checked;void action(async()=>{
          await invoke("desktop_organizer_preferences",{ai});setSuggestions([]);setGroups({});clearPreview();await refreshStatus();
        });}}/>启用本次 AI 建议</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={status?.usage ?? false} disabled={busy || !status}
        onChange={event=>{const usage=event.target.checked;void action(async()=>{
          await invoke("desktop_organizer_preferences",{usage});if(!usage && mode==="by_usage")setMode("minimum_move");
          clearPreview();await refreshStatus();
        });}}/>记录本次在格子里打开的项目</label>
    </div>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy || !status?.enabled} onClick={()=>void action(()=>capture())}>读取当前桌面</Button>
      <Button size="sm" variant="secondary" disabled={busy || !snapshot} onClick={()=>void action(save)}>保存快照</Button>
      <Button size="sm" variant="secondary" disabled={busy || !status?.enabled || !status.captured_at} onClick={()=>void action(()=>capture(true))}>与上次快照比较</Button>
    </div>
    {busy && <p role="status" className="text-sm">正在处理…</p>}
    {status?.captured_at && <p className="text-xs text-[var(--text-secondary)]">
      上次快照 {new Date(status.captured_at).toLocaleString()} · {status.saved_icons} 个图标
    </p>}
    {history.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm">
      <label>历史快照 <select value={activeBaseline?.id ?? ""} onChange={event=>{setBaselineId(event.target.value);setDiff(null);}}>
        {history.map(item=><option key={item.id} value={item.id}>{new Date(item.captured_at).toLocaleString()} · {item.icon_count} 项</option>)}
      </select></label>
      <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void action(exportSnapshot)}>导出快照</Button>
      <Button size="sm" variant="secondary" disabled={busy || !status?.enabled || !activeBaseline} onClick={()=>activeBaseline && void action(()=>restore(activeBaseline.id))}>预览恢复布局</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setConfirm(true)}>清除本机记录</Button>
    </div>}
    {diff && <p className="text-sm" role="status">新增 {diff.added} · 缺失 {diff.missing} · 原生位置变化 {diff.moved}
      {diff.view_changed ? " · 桌面视图已变化" : " · 桌面视图一致"}</p>}
    {!!diff?.changes?.length && <details>
      <summary>查看快照差异</summary>
      <ul className="max-h-48 overflow-auto text-sm">{diff.changes.map((change,index)=>
        <li key={index}>{change.title} · {change.before ? xy(change.before) : "新增"} → {change.after ? xy(change.after) : "缺失"}</li>)}</ul>
    </details>}
    {snapshot && <>
      <p className="text-sm">Explorer 图标共 {snapshot.view.icons.length} 个 · 自动排列{stateLabel(snapshot.view.auto_arrange)} · 对齐网格{stateLabel(snapshot.view.snap_to_grid)}</p>
      {autoArrange && <div className="desktop-organizer-sort-summary">
        <h3>Windows 排序</h3>
        <p>当前排序为{sortDescription(snapshot.view.sort_columns)}。</p>
        {snapshot.view.sort_columns?.length === 0 && <p>恢复会切回 Windows 默认排序规则。Windows 可能保留排序后的图标先后顺序。</p>}
        <p>自动排列已开启。排序作用于整个桌面，由 Windows 决定每个图标的位置。逐项拖动需要先在 Windows 桌面右键菜单的「查看」中关闭「自动排列图标」。</p>
      </div>}
      {!autoArrange && !snapshot.view.projection_valid && <p className="text-sm" role="status">当前 DPI 上下文无法对齐，可查看图标及 Explorer 原坐标。</p>}
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">{autoArrange ? "排序依据" : "整理方式"} <select value={autoArrange ? sortStrategy : mode} onChange={event=>{setMode(event.target.value as typeof mode);clearPreview();}}>
          {!autoArrange && <option value="minimum_move">保留位置，处理冲突</option>}
          <option value="by_name">按名称排列</option><option value="by_type">按类型排列</option>
          {!autoArrange && <option value="by_edge">归位到屏幕边缘</option>}
          {!autoArrange && status?.usage && <option value="by_usage">按近期使用排列</option>}
        </select></label>
        <Button size="sm" disabled={busy || (!autoArrange && !snapshot.view.projection_valid)} onClick={()=>void action(async()=>{
          const result=await invoke<Proposal>("desktop_organizer_preview",{snapshotId:snapshot.id,rules:rulesFor(snapshot.view)});
          setProposal(result);setAfter(true);
        })}>{autoArrange ? "预览 Windows 排序" : "生成整理预览"}</Button>
        {proposal && <>
          {!autoArrange && <Button size="sm" variant="secondary" onClick={()=>setAfter(!after)}>{after ? "查看当前排布" : "查看候选排布"}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void action(checkProposal)}>核对桌面变化</Button>
          {status?.native_apply && <Button size="sm" disabled={busy || proposal.blocked || !(proposal.shell_sort || proposal.moved)} onClick={()=>void action(apply)}>{proposal.shell_sort ? "应用 Windows 排序" : "应用布局"}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={clearPreview}>放弃预览</Button>
        </>}
      </div>
      {autoArrange && proposal && <div className="desktop-organizer-sort-summary" role="status">
        {proposal.shell_sort && <p><strong>{proposal.shell_sort.label}</strong> · 整个桌面，共 {proposal.shell_sort.affected} 项</p>}
        {proposal.shell_sort && <><p>{sortDescription(proposal.shell_sort.before)} → {sortDescription(proposal.shell_sort.after)}</p>
          {proposal.shell_sort.after.length === 0 && <p>将恢复默认排序规则；图标的先后顺序由 Windows 决定。</p>}</>}
        {proposal.warnings.map(warning => <p key={warning}>{warning}</p>)}
      </div>}
      {!autoArrange && <>
      <Preview view={snapshot.view} proposal={proposal} after={after} selected={selected} protectedZones={protectedZones} onSelect={select}
        locked={locked} manual={manual} busy={busy} onPlace={place}/>
      {status?.ai_plan && <details>
        <summary>AI 分类建议</summary>
        <p className="text-sm">使用当前模型，最多分析 100 项的类别与编号。</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={includeNames}
          onChange={event=>setIncludeNames(event.target.checked)}/>本次同时发送图标显示名称</label>
        <Button size="sm" variant="secondary" disabled={busy} onClick={()=>setConfirmAi(true)}>请模型建议分类</Button>
        {suggestions.length>0 && <ul className="max-h-40 overflow-auto text-sm">
          {suggestions.map(item=><li key={item.id}>{snapshot.view.icons.find(icon=>icon.id===item.id)?.title} · {groupNames[item.group]} · {item.reason}</li>)}
        </ul>}
        {suggestions.length>0 && <Button size="sm" onClick={()=>{
          setGroups(Object.fromEntries(suggestions.map(item=>[item.id,item.group])));setMode("by_type");clearPreview();setNotice("已采纳分类。生成整理预览可查看布局。");
        }}>采纳分类</Button>}
      </details>}
      <details>
        <summary>添加保护区</summary>
        <div className="desktop-organizer-fields">
          {(["x","y","width","height"] as const).map((field,index)=><Input key={field} type="number"
            label={["左上角 X","左上角 Y","宽度","高度"][index]} value={zone[field]} onChange={event=>setZone(previous=>({...previous,[field]:event.target.value}))}/>)}
        </div>
        <Button size="sm" variant="secondary" disabled={protectedZones.length>=32} onClick={addZone}>添加矩形保护区</Button>
        {protectedZones.map((area,index)=><div key={index} className="flex flex-wrap items-center gap-2 text-xs">
          <span>保护区 {index+1} · {xy(area)} · {area.width} × {area.height} px</span><Button size="sm" variant="ghost"
            onClick={()=>{setProtected(previous=>previous.filter((_,i)=>i!==index));clearPreview();}}>移除</Button></div>)}
      </details>
      {icon && <div className="space-y-2">
        <label className="desktop-organizer-fields"><input disabled={icon.category==="shell"} type="checkbox"
          checked={icon.category==="shell" || locked.includes(icon.id)} onChange={event=>{
            if(event.target.checked){setLocked(previous=>[...previous,icon.id]);setManual(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==icon.id)));}
            else setLocked(previous=>previous.filter(id=>id!==icon.id));
            clearPreview();
          }} />锁定「{icon.title}」原位置</label>
        {icon.category!=="shell" && !locked.includes(icon.id) && snapshot.view.projection_valid && <>
          <div className="desktop-organizer-fields">
            <Input label="候选位置 X" type="number" value={targetX} onChange={event=>setX(event.target.value)}/>
            <Input label="候选位置 Y" type="number" value={targetY} onChange={event=>setY(event.target.value)}/>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={addManual}>加入手动位置</Button>
            {manual[icon.id] && <Button size="sm" variant="ghost" onClick={() => {
              setManual(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== icon.id)));
              clearPreview();
            }}>清除手动位置</Button>}
          </div>
        </>}
      </div>}
      {proposal && <div role="status" className="text-sm">预计调整 {proposal.moved} · 原位 {proposal.unchanged}
        {proposal.warnings.map(message=><p key={message}>{message}</p>)}</div>}
      <div className="desktop-organizer-items" aria-label="桌面图标清单">
        {snapshot.view.icons.map(item => {
          const change=proposal?.entries.find(entry=>entry.id===item.id);
          return <button key={item.id} type="button" aria-pressed={selected===item.id}
            onClick={()=>select(item.id)}><strong title={item.title}>{item.title}</strong><span>
              {labels[item.category]} · {xy(snapshot.view.projection_valid ? item.screen : item.view)}
              {manual[item.id] ? ` · 手动 ${xy(manual[item.id])}` : ""}
              {change && after ? ` → ${xy(change.after)} · ${change.reason}` : ""}
            </span></button>;
        })}
      </div>
      </>}
    </>}
    <details open={showOperations} onToggle={event => {
      const open = event.currentTarget.open;
      if (open && !showOperations) void action(refreshOperations);
      setShowOperations(open);
    }}>
      <summary>整理操作记录</summary>
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void action(refreshOperations)}>刷新操作记录</Button>
      {operations.map(operation=><div className="space-y-1 border-b border-[var(--border-soft)] py-2 text-sm" key={operation.id}>
        <strong>{operationLabels[operation.status] ?? operation.status}</strong>
        {operation.receipt?.message && <p>{operation.receipt.message}</p>}
        {operation.receipt?.verified !== undefined && <p>已到位 {operation.receipt.verified} · 待处理 {operation.receipt.unresolved}</p>}
        {operation.receipt?.items?.map(item=><p key={item.id}>{item.title} · {itemLabels[item.status]} · {item.actual ? xy(item.actual) : "—"} → {xy(item.target)}</p>)}
        {operation.status === "uncertain" && <Button size="sm" variant="secondary" disabled={busy || !status?.enabled}
          onClick={()=>void action(async()=>{await invoke("desktop_organizer_reconcile",{operationId:operation.id});await refreshOperations();await refreshStatus();})}>重新读回</Button>}
        {operation.receipt?.source_snapshot_id && !["applying","uncertain","authorized"].includes(operation.status) && <Button size="sm" variant="secondary" disabled={busy || !status?.enabled}
          onClick={()=>void action(()=>restore(operation.receipt!.source_snapshot_id!))}>预览撤销本次整理</Button>}
      </div>)}
    </details>
    <ConfirmDialog open={confirm} title="清除本机桌面整理记录" description="删除本档案的快照、提案和操作记录。Explorer 图标会保留当前位置。"
      confirmLabel="清除记录" onCancel={()=>setConfirm(false)} onConfirm={async()=>{
        setConfirm(false);await action(async()=>{await invoke("desktop_organizer_clear");setSnapshot(null);clearPreview();setDiff(null);setOperations([]);await refreshStatus();});
      }}/>
    <ConfirmDialog open={confirmAi} title="发送本次分类请求"
      description={includeNames ? "本次会发送图标编号、类别和显示名称给已配置模型。" : "本次会发送图标编号与类别给已配置模型。"}
      confirmLabel="发送请求" onCancel={()=>setConfirmAi(false)} onConfirm={async()=>{setConfirmAi(false);await action(suggest);}}/>
  </section>;
}
function integer(value:number) {
  return Number.isInteger(value) && value>=-2147483648 && value<=2147483647;
}
