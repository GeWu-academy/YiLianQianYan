import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, ConfirmDialog, Input } from "../../components/ui";
import { firstVacancy, MAX_CARDS_PER_PAGE, MAX_COLUMNS, pageOnMonitor, updatePage, upsertCard, widgets } from "./workbenchGrid";
import { getSnapshot, getWindowState, saveLayout, setWorkbenchOpen, type Card, type Entry, WORKBENCH_SIGNALS } from "./desktopWorkbenchApi";

type Reference = { id: string; title: string; status: string; kind: string };
type ProductTarget = {id:string;title:string;kind:string};
const targetNames:Record<string,string>={knowledge:"知识资料",agent:"智能体",workflow:"工作流"};
const stateLabels: Record<string, string> = {
  available: "可用", missing: "找不到原项目", replaced: "原路径已指向不同项目",
  permission_denied: "权限不足", offline_placeholder: "云端占位", unresolved: "无法定位", unsupported: "格式不支持",
};
const request = <T,>(kind: string, args?: Record<string,unknown>) => invoke<T>("desktop_virtual_folder",{action:{kind,...args}});

function signal() {
  const channel = new BroadcastChannel(WORKBENCH_SIGNALS);
  channel.postMessage({ kind: "saved" });
  channel.close();
}

export function FolderEntries({ folder, onChanged }: { folder: Entry; onChanged?: () => void }) {
  const [items, setItems] = useState<Reference[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [armed, setArmed] = useState(false);
  const [drop, setDrop] = useState(false);
  const [targets,setTargets]=useState<ProductTarget[]>([]);
  const [target,setTarget]=useState("");
  const refresh = () => request<Reference[]>("list",{folder:folder.id}).then(setItems);
  useEffect(() => {
    void refresh().catch(e=>setError(String(e)));
    void request<{drop:boolean}>("features").then(value=>setDrop(value.drop)).catch(()=>{});
    return () => {void request("disarm_drop").catch(()=>{});};
  },[folder.id]);
  async function update(task: () => Promise<unknown>, changed = true) {
    setBusy(true);setError("");setNotice("");
    try {await task();await refresh();if (changed) {signal();onChanged?.();}}
    catch (e) {setError(String(e));}
    finally {setBusy(false);}
  }
  function move(index:number, destination:number) {
    if(destination<0 || destination>=items.length || index===destination) return;
    const sorted = items.map(item=>item.id);
    sorted.splice(destination,0,...sorted.splice(index,1));
    void update(()=>request("sort",{folder:folder.id,ids:sorted}));
  }
  const select = (directory:boolean,replace?:string) => update(()=>request("pick",{folder:folder.id,directory,replace}));
  return <section aria-label={folder.title} className="space-y-3">
    <p className="text-sm">格子保存快捷引用，原文件保留在原目录。</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={()=>void select(false)}>选择文件</Button>
      <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void select(true)}>选择文件夹</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void update(async()=>{},false)}>刷新引用</Button>
      {drop && !armed && <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void update(async()=>{
        await request("arm_drop",{folder:folder.id});setArmed(true);setNotice("可以拖入本地项目，再确认添加。");
      },false)}>接收本地拖入</Button>}
      {armed && <Button size="sm" disabled={busy} onClick={()=>void update(async()=>{
        const result=await request<{added:number;skipped:number}>("add_dropped",{folder:folder.id});setArmed(false);
        setNotice(`已处理 ${result.added} 项，跳过 ${result.skipped} 项。`);
      })}>确认添加拖入项目</Button>}
    </div>
    <details onToggle={event=>{if(event.currentTarget.open)void request<ProductTarget[]>("product_targets")
      .then(setTargets).catch(error=>setError(String(error)));}}>
      <summary>添加应用内引用</summary>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">绑定对象 <select value={target} onChange={event=>setTarget(event.target.value)}>
          <option value="">请选择</option>
          {targets.map((item,index)=><option key={item.kind+item.id} value={index}>{targetNames[item.kind]} · {item.title}</option>)}
        </select></label>
        <Button size="sm" variant="secondary" disabled={busy || !target || !targets[Number(target)]} onClick={()=>void update(async()=>{
          const item=targets[Number(target)];
          await request("attach_product",{folder:folder.id,target_kind:item.kind,id:item.id});setTarget("");
        })}>添加引用</Button>
      </div>
    </details>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {items.length===0 && <p className="text-sm text-[var(--text-muted)]">格子内还没有引用</p>}
    <ul className="max-h-72 space-y-2 overflow-y-auto">
      {items.map((item,index)=><li key={item.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--border-soft)] py-1"
        onDragOver={event=>{if(event.dataTransfer.types.includes("application/x-yilian-reference"))event.preventDefault();}}
        onDrop={event=>{
          const id=event.dataTransfer.getData("application/x-yilian-reference");
          if(id){event.preventDefault();const origin=items.findIndex(entry=>entry.id===id);if(origin>=0)move(origin,index);}
        }}>
        <button type="button" draggable={!busy} onDragStart={event=>event.dataTransfer.setData("application/x-yilian-reference",item.id)}
          disabled={busy || item.status!=="available"} className="min-w-24 flex-1 break-all text-left text-sm"
          onClick={()=>void update(()=>request("open",{folder:folder.id,id:item.id}),false)}>{item.title}</button>
        <span className="text-xs text-[var(--text-muted)]">{stateLabels[item.status] ?? item.status}</span>
        <Button size="sm" variant="ghost" aria-label={`上移${item.title}`} disabled={busy || index===0} onClick={()=>move(index,index-1)}>↑</Button>
        <Button size="sm" variant="ghost" aria-label={`下移${item.title}`} disabled={busy || index===items.length-1} onClick={()=>move(index,index+1)}>↓</Button>
        {item.status!=="available" && item.kind==="local" && <>
          <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void select(false,item.id)}>重新绑定文件</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void select(true,item.id)}>重新绑定文件夹</Button>
        </>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void update(()=>request("remove",{folder:folder.id,id:item.id}))}>移除引用</Button>
      </li>)}
    </ul>
  </section>;
}

export default function DesktopVirtualFolders() {
  const [folders,setFolders]=useState<Entry[]>([]);
  const [name,setName]=useState("");
  const [selected,setSelected]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const current=folders.find(folder=>folder.id===selected);
  const refresh=async()=>{const snapshot=await getSnapshot();setFolders(snapshot.catalog.folders ?? []);};
  useEffect(()=>{void refresh().catch(error=>setError(String(error)));},[]);
  async function edit(task:()=>Promise<void>) {
    setBusy(true);setError("");setNotice("");
    try {await task();await refresh();signal();}
    catch(error) {setError(String(error));}
    finally {setBusy(false);}
  }
  async function pinToDesktop(folder: Entry) {
    const [snapshot, state] = await Promise.all([getSnapshot(), getWindowState()]);
    const pages = pageOnMonitor(snapshot.layout.pages, state.activeMonitorId ?? state.preferredMonitorId, state.monitors.map(m => m.id));
    const selectedPage = localStorage.getItem(`yilian.desktop.page.${snapshot.scope}`);
    const page = pages.find(item => item.id === selectedPage) ?? pages[0];
    if (!page) throw new Error("请先在这个显示器上新建桌面页。");
    if (!page.cards.some(card => card.kind === "folder" && card.resource_id === folder.id)) {
      const card: Card = { id: crypto.randomUUID(), kind: "folder", resource_id: folder.id, x: 0, y: 0, w: widgets.folder.w, h: widgets.folder.h };
      // Start close to the left edge so the folder stays visible even on narrow displays.
      const position = firstVacancy(page, card, card.w) ?? firstVacancy(page, card, MAX_COLUMNS);
      if (!position || page.cards.length >= MAX_CARDS_PER_PAGE) throw new Error("这一页已经放满，请在桌面切换到有空位的页面。");
      const layout = updatePage(snapshot.layout, page.id, current => upsertCard(current, { ...card, ...position }));
      await saveLayout(snapshot.scope, snapshot.revision, layout);
    }
    await setWorkbenchOpen(true);
    setNotice(`「${folder.title}」已放到桌面页「${page.name}」。`);
  }
  return <section aria-label="虚拟格子" className="space-y-3">
    <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{
      event.preventDefault();void edit(async()=>{
        const created=await request<{id:string}>("create",{title:name});setName("");setSelected(created.id);
      });
    }}>
      <Input label="格子名称" value={name} maxLength={100} onChange={event=>setName(event.target.value)}/>
      <Button type="submit" disabled={busy || !name.trim()}>新建格子</Button>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    <div className="flex flex-wrap gap-2">
      {folders.map(folder=><Button size="sm" variant={selected===folder.id?"primary":"secondary"} key={folder.id}
        aria-pressed={selected===folder.id} onClick={()=>{setSelected(folder.id);setNotice("");}}>{folder.title}</Button>)}
    </div>
    {current && <><Button size="sm" disabled={busy} onClick={()=>void edit(()=>pinToDesktop(current))}>放到 Windows 桌面</Button>
      <FolderEntries key={current.id} folder={current} onChanged={()=>{void refresh().catch(e=>setError(String(e)));}}/>
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setConfirm(true)}>删除格子</Button></>}
    <ConfirmDialog open={confirm} title="删除虚拟格子" description="这个格子及它的引用会被移除，原文件与其他格子保持可用。"
      confirmLabel="删除格子" onCancel={()=>setConfirm(false)} onConfirm={async()=>{
        setConfirm(false);if(current)await edit(async()=>{await request("delete",{folder:current.id});setSelected("");});
      }}/>
  </section>;
}
