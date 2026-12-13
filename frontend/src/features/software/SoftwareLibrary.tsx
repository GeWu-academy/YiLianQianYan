import { useRef, type KeyboardEvent } from "react";
import { ChevronDown, Folder, Search, SearchX, X } from "lucide-react";
import type { SoftwareRegistration, SoftwareSnapshot } from "../../api/software";
import type { Workspace } from "../../api/workspaces";
import { Button } from "../../components/ui";
import { SoftwareMark } from "./SoftwareArtwork";
import { filterSoftware, softwareModeLabel, softwareSessionActive } from "./softwarePolicy";

interface Props {
  data: SoftwareSnapshot;
  selected: string;
  busy: boolean;
  query: string;
  setQuery: (text:string)=>void;
  workspaces: Workspace[];
  workspace: string;
  setWorkspace: (id:string)=>void;
  onSelect: (id:string)=>void;
}
export default function SoftwareLibrary({data, selected, busy, query, setQuery, workspaces, workspace, setWorkspace, onSelect}: Props) {
  const search = useRef<HTMLInputElement>(null);
  const shown = filterSoftware(data.registrations,query,workspace);
  const active = data.sessions.filter(softwareSessionActive);
  const connected = new Set(active.map(item=>item.registration_id));
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".software-list-item:enabled"));
    if (!rows.length) return;
    event.preventDefault();
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length-1 :
      (i + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[next].focus();
  }
  return <aside id="software-catalog" className="software-catalog" aria-label="软件库">
    <div className="sw-library-heading">
      <h2>我的软件</h2><span>{data.registrations.length}</span>
      <small>{connected.size} 个已连接</small>
    </div>
    <div className="sw-library-fields">
      <div className="sw-search">
        <Search size={16} aria-hidden="true"/>
        <input ref={search} value={query} onChange={event=>setQuery(event.target.value)}
          placeholder="搜索名称或路径" aria-label="搜索登记软件" aria-keyshortcuts="Control+f"
          onKeyDown={event=>{
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); }
            if (event.key === "Enter" && shown.length === 1 && !busy) onSelect(shown[0].id);
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.currentTarget.closest("aside")?.querySelector<HTMLButtonElement>(".software-list-item:enabled")?.focus();
            }
          }}/>
        {query ? <button type="button" aria-label="清空搜索" onClick={()=>{setQuery("");search.current?.focus();}}><X size={14}/></button>
          : <kbd>Ctrl F</kbd>}
      </div>
      <label className="sw-workspace-filter">
        <Folder size={15} aria-hidden="true"/>
        <select value={workspace} aria-label="项目筛选" onChange={event=>setWorkspace(event.target.value)}>
          <option value="">全部项目与个人软件</option>
          {workspaces.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true"/>
      </label>
    </div>
    <div className="software-list" aria-label="已登记软件" onKeyDown={navigate}>
      {shown.map(item=>{
        const sessions = active.filter(s=>s.registration_id===item.id);
        const first = sessions[0];
        const project = workspaces.find(project=>project.id===item.workspace_id)?.name ?? (item.workspace_id ? "关联项目" : "个人软件");
        const status = sessions.length > 1 ? sessions.length + " 个窗口" : !first ? "未连接" :
          first.window.minimized ? "已最小化" : !first.window.visible ? "已隐藏" :
          first.window.mode === "embedded" ? "已嵌入" : first.window.mode === "independent" ? "已连接" : softwareModeLabel(first.window.mode);
        return <LibraryItem key={item.id} app={item} project={project} status={status} active={!!first}
          selected={selected===item.id} busy={busy} onSelect={onSelect}/>;
      })}
      {!shown.length && <div className="sw-no-match" role="status">
        <SearchX size={23} aria-hidden="true"/><strong>没有匹配的软件</strong>
        <Button size="sm" variant="ghost" onClick={()=>{setWorkspace("");setQuery("");search.current?.focus();}}>清除筛选</Button>
      </div>}
    </div>
  </aside>;
}

function LibraryItem({ app, project, status, active, selected, busy, onSelect }: {
  app:SoftwareRegistration; project:string; status:string; active:boolean; selected:boolean; busy:boolean; onSelect:(id:string)=>void;
}) {
  return <button type="button" className={"software-list-item" + (selected ? " is-selected" : "")}
    aria-pressed={selected} disabled={busy} title={app.name+" · "+app.executable} onClick={()=>onSelect(app.id)}>
    <SoftwareMark app={app}/>
    <span className="sw-app-identity">
      <strong>{app.name}</strong>
      <small className="software-list-meta"><span>{project}</span><span data-live={active} className="software-list-status">{status}</span></small>
    </span>
  </button>;
}
