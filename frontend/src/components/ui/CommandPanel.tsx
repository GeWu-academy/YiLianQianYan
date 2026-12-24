import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, Check, MessageSquareText, Search, SearchX, X } from "lucide-react";
import { useTheme } from "../../theme";
import { prepareMessageFocus } from "../chat/messageSearchFocus";
import { useDialogFocusLifecycle } from "./useDialogFocusLifecycle";
import { searchChatText } from "../../api/conversations";
import { localSources } from "../layout/commandSources";
import type { ProductPreferences } from "../system/productPreferences";
import { filters, getPaletteResults, getRecentCommandIds, paletteView, savedFavorites, saveRecentCommandId, type Scope, type CommandItem } from "./commandModel";
import "./commandPalette.css";

type Source = keyof typeof localSources;
type SourceState = {items:CommandItem[]; failed:boolean};
function useSources(visible: CommandItem[], ready: boolean, retry: number) {
  const [data,set] = useState<Record<string,SourceState>>({});
  useEffect(()=>{
    let alive = true;
    set({});
    if (!ready) return;
    for (const appId of Object.keys(localSources) as Source[]) {
      const app = visible.find(row=>row.appId===appId);
      if (!app) continue;
      const publish = (items:CommandItem[],failed:boolean) => {
        if (alive) set(previous=>({...previous,[appId]:{items,failed}}));
      };
      void localSources[appId]().then(rows=>publish(rows.map(row=>({
        ...row, id:"local-"+appId+"-"+encodeURIComponent(row.id), appId, icon:app.icon, local:true,
      })),false)).catch(()=>publish([],true));
    }
    return ()=>{alive=false;};
  },[visible,ready,retry]);
  return data;
}

function useMessageMatches(phrase:string, retry:number) {
  const [data,set] = useState<{phrase:string; rows:CommandItem[]; more:boolean; failed:boolean}>();
  useEffect(()=>{
    set(undefined);
    if (!phrase) return;
    let alive=true;
    const timer=window.setTimeout(async()=>{
      const result=await searchChatText(phrase);
      if(!alive)return;
      if(!result.ok) {set({phrase,rows:[],failed:true,more:false});return;}
      const rows = result.data.matches.map(hit=>({
        id:"message-"+encodeURIComponent(hit.message_id), title:hit.title || "未命名对话",
        group:"消息正文", local:true, appId:"chat", keywords:[], icon:<MessageSquareText size={18}/>,
        to:"/chat/"+encodeURIComponent(hit.conversation_id)+"?message="+encodeURIComponent(hit.message_id),
        messageId:hit.message_id, snippet:hit.snippet.split(/\r?\n/).find(line=>line.toLowerCase().includes(phrase.toLowerCase()))?.trim() || hit.snippet, updatedAt:hit.at, description:hit.role==="user"?"我":"助手",
      }));
      set({phrase,rows,more:result.data.more,failed:false});
    },220);
    return ()=>{alive=false;window.clearTimeout(timer);};
  },[phrase,retry]);
  return data?.phrase===phrase ? data : undefined;
}

function MatchedText({text,phrase}:{text:string;phrase:string}) {
  const start = phrase ? text.toLowerCase().indexOf(phrase.toLowerCase()) : -1;
  if(start<0)return <>{text}</>;
  return <>{text.slice(0,start)}<mark>{text.slice(start,start+phrase.length)}</mark>{text.slice(start+phrase.length)}</>;
}

function when(at:number) {
  const date = new Date(at), today=new Date();
  if (date.toDateString()===today.toDateString())return date.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false});
  return date.toLocaleDateString("zh-CN",{year:date.getFullYear()===today.getFullYear()?undefined:"numeric",month:"short",day:"numeric"});
}

interface PanelProps {
  preferences: ProductPreferences;
  ready: boolean;
  preferencesFailed: boolean;
  initialScope: Scope;
  initialQuery: string;
  onNavigate?: (route:string)=>void;
  close: ()=>void;
}
export default function CommandPanel({preferences,ready,preferencesFailed,initialScope,initialQuery,onNavigate,close}: PanelProps) {
  const [query,setQuery] = useState(initialQuery);
  const [scope,setScope] = useState(initialScope);
  const [composing,setComposing] = useState(false);
  const [selectedId,select] = useState<string>();
  const [retry,setRetry] = useState(0);
  const [recent] = useState(getRecentCommandIds);
  const [favorites] = useState(savedFavorites);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const panel = useDialogFocusLifecycle({open:true,onClose:close});
  const routerNavigate = useNavigate();
  const {theme,setMode} = useTheme();
  const visible = useMemo(()=>getPaletteResults(preferences,"",[]),[preferences]);
  const allowed = (id:string)=>visible.some(row=>row.appId===id);
  const local = useSources(visible,ready,retry);
  const active = (Object.keys(localSources) as Source[]).filter(id=>allowed(id) &&
    (scope==="all" || scope===id || (scope==="apps"&&id==="settings") || (scope==="recent" && (id==="chat"||id==="workspaces"))));
  const term = query.trim();
  const long = Array.from(term).length > 120;
  const body = ready && !composing && !long && allowed("chat") && (scope==="chat"||scope==="all") ? term : "";
  const found = useMessageMatches(body,retry);
  const failed = active.some(id=>local[id]?.failed) || found?.failed;
  const pending = !preferencesFailed && (!ready || active.some(id=>!local[id]) || Boolean(body&&!found));
  const results = useMemo(()=>paletteView(preferences,scope,query,Object.values(local).flatMap(s=>s.items),
    found?.rows ?? [],recent,favorites),[preferences,scope,query,local,found,recent,favorites]);
  const index = results.length ? Math.max(0,results.findIndex(row=>row.id===selectedId)) : -1;
  const selected=results[index];
  useEffect(()=>{
    if (selectedId) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest"});
  },[index,selectedId]);
  function resetSelection(){
    select(undefined);
    if(list.current)list.current.scrollTop=0;
  }
  function filter(next:Scope) {
    setScope(next); resetSelection(); input.current?.focus();
  }
  function edit(value:string) {
    setQuery(value); resetSelection();
  }
  function run(item:CommandItem) {
    if (item.messageId) prepareMessageFocus(item.messageId,term);
    if (!item.local) saveRecentCommandId(item.id);
    close();
    if ("to" in item) (onNavigate ?? routerNavigate)(item.to);
    else setMode(item.mode);
  }
  function onKeyDown(event:ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode===229 || composing) {
      event.stopPropagation(); return;
    }
    if(!selected)return;
    if(event.key==="Enter"){event.preventDefault(); run(selected);}
    else if(["ArrowUp","ArrowDown"].includes(event.key)){
      event.preventDefault();
      const next=(index+(event.key==="ArrowDown"?1:-1)+results.length)%results.length;
      select(results[next].id);
    }
  }
  return createPortal(<div className="cmd-overlay" role="presentation">
    <div className="ui-dialog-scrim cmd-scrim" aria-hidden="true" onClick={close}/>
    <div ref={panel} className="cmd-panel" role="dialog" aria-modal="true" aria-label="全局命令中心" tabIndex={-1}>
      <div className="cmd-search">
        <Search size={21} aria-hidden="true"/>
        <input ref={input} autoFocus type="text" role="combobox" aria-label="搜索应用、对话、空间、技能和角色"
          aria-autocomplete="list" aria-controls="command-listbox" aria-expanded="true"
          aria-activedescendant={selected ? "cmd-"+selected.id : undefined}
          value={query} autoComplete="off" spellCheck={false}
          onChange={e=>edit(e.target.value)} onKeyDown={onKeyDown}
          onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
          placeholder={scope==="all"?"搜索应用、对话正文、空间和技能":scope==="chat"?"搜索对话标题或消息原文":"搜索"+(scope==="apps"?"应用和设置":filters[scope])}/>
        {query && <button type="button" aria-label="清空输入" onClick={()=>{edit("");input.current?.focus();}}><X size={16}/></button>}
        <button type="button" aria-label="关闭命令中心" onClick={close}><kbd>Esc</kbd></button>
      </div>
      <div className="cmd-scopes" role="group" aria-label="搜索范围">
        {(Object.keys(filters) as Scope[]).filter(id=>id==="all"||id==="apps"||
          (id==="recent"?allowed("chat")||allowed("workspaces"):allowed(id))).map(id=>
          <button key={id} type="button" aria-pressed={scope===id} onClick={()=>filter(id)}>{filters[id]}</button>)}
      </div>
      <div className="cmd-results scrollbar-thin" ref={list} id="command-listbox" role="listbox" aria-label="命令建议列表">
        {results.map((row,i)=>{
          const previous = results[i-1];
          const label = row.snippet ? "消息正文" : !term && scope!=="recent" ? row.group : "";
          return <Fragment key={row.id}>
            {label && previous?.group!==row.group && <div className="cmd-group" role="presentation">{label}</div>}
            <button type="button" role="option" tabIndex={-1} className="cmd-row" data-personal={row.local}
              title={row.snippet ?? row.title} id={"cmd-"+row.id} aria-selected={i===index} onClick={()=>run(row)}
              onMouseMove={()=>select(row.id)}>
              <span className="cmd-icon">{row.icon}</span>
              <span className="cmd-copy">
                <span className="cmd-title"><MatchedText text={row.title} phrase={term}/></span>
                {row.snippet && <span className="cmd-snippet"><MatchedText text={row.snippet} phrase={term}/></span>}
              </span>
              {row.description && <span className="cmd-description" data-waiting={row.waiting}>{row.description}</span>}
              <span className="cmd-action">
                {row.updatedAt!==undefined && <time dateTime={new Date(row.updatedAt).toISOString()}>{when(row.updatedAt)}</time>}
                {"mode" in row && row.mode===theme.mode && <Check size={16} aria-label="当前外观"/>}
                {row.shortcut && <kbd>{row.shortcut}</kbd>}
                <ArrowUpRight size={16} aria-hidden="true"/>
              </span>
            </button>
          </Fragment>;
        })}
      </div>
      {!results.length && <div className="cmd-empty" role="status">
        {!pending && <SearchX size={27} aria-hidden="true"/>}
        <p>{pending?"正在查找…":failed?"部分内容暂时无法读取":term?"没有找到匹配的内容":"这里暂时没有内容"}</p>
        {!pending && scope!=="all" && <button type="button" onClick={()=>filter("all")}>在全部范围查找</button>}
        {!pending && scope==="all" && !failed && <span>试试对话里说过的一句话，或输入「安装技能」</span>}
      </div>}
      <footer>
        <span><kbd>↑</kbd><kbd>↓</kbd>选择</span>
        <span><kbd>Enter</kbd>打开</span>
        {failed && <button type="button" onClick={()=>setRetry(n=>n+1)}>重试</button>}
        <span className="cmd-count" role="status">{preferencesFailed?"本地内容暂不可用":pending?"正在查找…":failed?"部分来源不可用":long&&(scope==="chat"||scope==="all")?"正文最多搜 120 字":found?.more?"仅显示最近 30 条正文":results.length+" 项"}</span>
      </footer>
    </div>
  </div>,document.body);
}
