import { useContentTransition, usePanelScroll } from "../../components/ui/surfaceMotion";
import WorkspaceIcon from "../../components/ui/WorkspaceIcon";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {useSearchParams} from "react-router-dom";
import {Download,FileText,FolderOpen,Plus,RefreshCw,Sparkles,Trash2,Upload} from "lucide-react";
import {Button,ConfirmDialog,EmptyState,ErrorState,Input,Modal} from "../../components/ui";
import {deleteKnowledge,ensureKnowledgeCollection,getKnowledge,listKnowledge,searchKnowledge,knowledgeEmbeddingConfig,indexKnowledgeBatch,setKnowledgeVisibility,type KnowledgeVisibility,KnowledgeRequestError,type KnowledgeDocument,type KnowledgeDetail,type KnowledgeSearchHit,type KnowledgeCollection,type KnowledgeMembership} from "../../api/knowledge";
import {getResourceContent} from "../../api/resources";
import KnowledgeBuildPanel from "./KnowledgeBuildPanel";
import KnowledgeImportDialog from "./KnowledgeImportDialog";
import KnowledgeDocumentReader from "./KnowledgeDocumentReader";
import MemoryKnowledgeReferences from "../memory/MemoryKnowledgeReferences";
import {anchorForSearchHit,knowledgeSourceParams,readKnowledgeAnchor} from "./knowledgeAnchor";
import {KNOWLEDGE_FILE_FORMATS,useKnowledgeImport} from "./useKnowledgeImport";
import "./knowledgeLibrary.css";
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
export default function KnowledgeLibrary(){
 const[params,setParams]=useSearchParams();
 const mode=params.get("view")==="graph"?"graph":params.get("view")==="cards"?"cards":"list";
 const sourceAnchor=useMemo(()=>readKnowledgeAnchor(params),[params]);
 const[buildOpen,setBuildOpen]=useState(false);const[buildId,setBuildId]=useState<string|undefined>();
 const[collectionId,setCollectionId]=useState("");const[collections,setCollections]=useState<KnowledgeCollection[]>([]);const[memberships,setMemberships]=useState<KnowledgeMembership[]>([]);
 const[newCollectionOpen,setNewCollectionOpen]=useState(false),[collectionName,setCollectionName]=useState(""),[creatingCollection,setCreatingCollection]=useState(false),[collectionError,setCollectionError]=useState("");
 const[documents,setDocuments]=useState<KnowledgeDocument[]>([]);const[loading,setLoading]=useState(true);const[listError,setListError]=useState("");
 const[query,setQuery]=useState("");const[hits,setHits]=useState<KnowledgeSearchHit[]>([]);const[searching,setSearching]=useState(false);const[searchError,setSearchError]=useState("");
 const[removeError,setRemoveError]=useState("");
 const[importPickerOpen,setImportPickerOpen]=useState(false);
 const selected=params.get("document");
 const[detail,setDetail]=useState<KnowledgeDetail|null>(null);const[detailError,setDetailError]=useState("");const[detailAttempt,retryDetail]=useState(0);const[remove,setRemove]=useState<KnowledgeDocument|null>(null);
 const fileInput=useRef<HTMLInputElement>(null);const folderInput=useRef<HTMLInputElement>(null);const mounted=useRef(true);
 const refreshVersion=useRef(0);
 const refresh=useCallback(async()=>{
  const version=++refreshVersion.current;setListError("");setLoading(true);
  try{const result=await listKnowledge(collectionId||undefined);if(mounted.current&&version===refreshVersion.current){setDocuments(result.documents);setCollections(result.collections);setMemberships(result.memberships);}}
  catch(cause){if(mounted.current&&version===refreshVersion.current)setListError(message(cause));}
  finally{if(mounted.current&&version===refreshVersion.current)setLoading(false);}
 },[collectionId]);
 const imports=useKnowledgeImport(refresh,collectionId);
 const{importing,addFiles}=imports;
 const [searchMode,setSearchMode]=useState<"text"|"vector"|"semantic">("text");
 const [semantic,setSemantic]=useState<{configured:boolean;local:boolean;model:string}>();
 const [indexing,setIndexing]=useState(false);
 const [indexInfo,setIndexInfo]=useState("");
 const [indexError,setIndexError]=useState("");
 const [indexRevision,setIndexRevision]=useState(0);
 const [incomplete,setIncomplete]=useState(false);
 const stopIndex=useRef(false);
 useEffect(()=>{let active=true;knowledgeEmbeddingConfig().then(cfg=>{if(active)setSemantic(cfg);}).catch(()=>{});return()=>{active=false;stopIndex.current=true;};},[]);
 async function indexDocuments(){
  if(indexing)return;
  setIndexing(true);setIndexError("");setIndexInfo("正在建立资料索引…");stopIndex.current=false;
  let total=0;
  try{
    let more=true;
    while(more && !stopIndex.current){
      const batch=await indexKnowledgeBatch(collectionId||undefined);
      total+=batch.indexed;more=batch.more;
      if(mounted.current)setIndexInfo(`本次已建立 ${total} 个片段 · ${batch.dimension} 维`);
    }
    if(mounted.current){setIndexRevision(n=>n+1);setIndexInfo(`${more?"已停止后续批次":"当前集合索引已就绪"} · 本次 ${total} 个片段`);}
  }catch(cause){if(mounted.current)setIndexError(message(cause));}
  finally{if(mounted.current)setIndexing(false);}
 }
 const [visibilityBusy,setVisibilityBusy]=useState(false);
 const [visibilityError,setVisibilityError]=useState("");
 const searchQuery=query.trim();
 const resultsLoading=searchQuery ? searching : loading;
 const resultsError=searchQuery ? searchError : listError;
 const resultView = JSON.stringify([mode, collectionId, Boolean(searchQuery)]);
 const resultTransition = useContentTransition<HTMLDivElement>(resultView);
 const resultScroll = usePanelScroll<HTMLDivElement>(resultView, !resultsLoading);
 function selectCollection(id: string) {
  resultScroll.remember();
  setCollectionId(id);
  if(mode==="graph") changeView("list");
 }

 function changeView(view: string) {
  resultScroll.remember();
  setParams(current=>{const next=new URLSearchParams(current);next.set("view",view);return next;});
 }

 function openDocument(id?: string, anchor?: URLSearchParams) {
  setParams(current=>{
   const next=new URLSearchParams(current);
   for(const name of ["document","version","start","end"])next.delete(name);
   if(id)next.set("document",id);
   anchor?.forEach((value,name)=>next.set(name,value));
   return next;
  }, { replace: !id && !anchor });
 }

 function importFiles(files: File[]) {
  if (!files.length || importing) return;
  setImportPickerOpen(false);
  void addFiles(files);
 }

 function closeImport() {
  setImportPickerOpen(false);
  imports.setOpen(false);
 }
 const membershipByDocument=useMemo(()=>{
  const result=new Map<string,KnowledgeMembership[]>();
  for(const membership of memberships){const previous=result.get(membership.document_id)||[];previous.push(membership);result.set(membership.document_id,previous);}
  return result;
 },[memberships]);
 useEffect(()=>{mounted.current=true;folderInput.current?.setAttribute("webkitdirectory","");void refresh();return()=>{mounted.current=false;};},[refresh]);
 useEffect(() => {
  setHits([]);setIncomplete(false);
  setSearchError("");
  setSearching(Boolean(searchQuery));
  if (!searchQuery) return;

  let active = true;
  const timer = window.setTimeout(() => {
   void searchKnowledge(searchQuery, collectionId || undefined, searchMode)
    .then(result => { if (active){setHits(result.hits);setIncomplete(Boolean(result.needs_index));} })
    .catch(cause => { if (active) setSearchError(message(cause)); })
    .finally(() => { if (active) setSearching(false); });
  }, 220);
  return () => { active = false; window.clearTimeout(timer); };
 }, [searchQuery, documents, collectionId, searchMode,indexRevision]);
 useEffect(()=>{
  let active=true;
  setDetail(null);
  setDetailError("");
  if(selected)void getKnowledge(selected,false).then(result=>{if(active)setDetail(result);}).catch(cause=>{
   if(!active)return;
   if(cause instanceof KnowledgeRequestError && (cause.status===401||cause.status===403))setDetailError("当前权限无法读取来源，请检查资料访问授权。");
   else if(cause instanceof KnowledgeRequestError && cause.status===404)setDetailError("来源资料已移除，或链接指向的资料已失效。");
   else setDetailError(message(cause));
  });
  return()=>{active=false;};
 },[selected,detailAttempt]);
 async function download(){if(!detail)return;try{const blob=await getResourceContent(detail.document.resource_id);const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=detail.document.name;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(cause){setDetailError(message(cause));}}
 async function createCollection(){if(!collectionName.trim()||creatingCollection)return;setCreatingCollection(true);setCollectionError("");try{const result=await ensureKnowledgeCollection(collectionName.trim());setCollectionId(result.collection.id);setNewCollectionOpen(false);setCollectionName("");await refresh();}catch(cause){setCollectionError(message(cause));}finally{setCreatingCollection(false);}}
 return <div className="knowledge-library knowledge-collections-layout" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();importFiles(Array.from(event.dataTransfer.files));}}>
  <aside className="knowledge-collections" aria-label="知识集合">
    <div className="knowledge-collections-header"><h2>我的集合</h2><Button size="sm" iconOnly variant="ghost" aria-label="新建集合" title="新建集合" onClick={()=>{setCollectionError("");setNewCollectionOpen(true);}}><Plus size={17}/></Button></div>
    <div className="knowledge-collection-list scrollbar-thin">
      <button type="button" aria-current={!collectionId?"page":undefined} onClick={()=>selectCollection("")}><WorkspaceIcon name="knowledge-base" size={17}/><span>全部资料</span></button>
      {collections.map(collection=><button type="button" key={collection.id} title={collection.name} aria-current={collectionId===collection.id?"page":undefined} onClick={()=>selectCollection(collection.id)}><FolderOpen size={17} aria-hidden="true"/><span>{collection.name}</span><small>{collection.document_count > 999 ? "999+" : collection.document_count}</small></button>)}
    </div>
  </aside>
  <div className="knowledge-collection-content">
   <div className="knowledge-library-toolbar">
    <Button size="sm" variant="secondary" className="knowledge-new-collection-mobile" onClick={()=>{setCollectionError("");setNewCollectionOpen(true);}}><Plus size={15}/>新建集合</Button>
    <Button size="sm" className="knowledge-import-action" onClick={()=>importing ? imports.setOpen(true) : setImportPickerOpen(true)}><Upload size={15}/>{importing ? "查看导入进度" : "导入资料"}</Button>
    <Button size="sm" variant="secondary" onClick={()=>{setBuildId(undefined);setBuildOpen(true);}}><Sparkles size={15}/>AI 构建知识</Button>
    {!importing && imports.progress.total > 0 && <Button size="sm" variant="ghost" onClick={()=>imports.setOpen(true)}>查看导入结果</Button>}
    <Button size="sm" iconOnly variant="ghost" onClick={()=>void refresh()} aria-label="刷新知识库"><RefreshCw size={15}/></Button>
    <select aria-label="知识分类" className="knowledge-collection-filter" value={collectionId} onChange={event=>selectCollection(event.target.value)}><option value="">全部资料</option>{collections.map(collection=><option key={collection.id} value={collection.id}>{collection.name}（{collection.document_count}）</option>)}</select>
    <div className="management-status-tabs" aria-label="资料库视图">
      {[["list","列表"],["cards","卡片"],["graph","引用图谱"]].map(([id,label])=><button key={id} type="button" aria-pressed={mode===id} onClick={()=>changeView(id)}>{label}</button>)}
    </div>
    {mode!=="graph" && <><select aria-label="资料检索方式" value={searchMode} onChange={e=>setSearchMode(e.target.value as "text"|"vector"|"semantic")}>
      <option value="text">正文精确搜索</option><option value="vector">本地词项向量</option><option value="semantic" disabled={!semantic?.configured}>模型语义检索{semantic?.configured?` · ${semantic.model}`:" · 待配置"}</option></select>
    <Input aria-label="搜索知识内容" placeholder="搜索文档内容或名称…" value={query} onChange={event=>setQuery(event.target.value)}/></>}
    <input ref={fileInput} type="file" accept={KNOWLEDGE_FILE_FORMATS} multiple hidden aria-label="选择知识文档" onChange={event=>{importFiles(Array.from(event.target.files??[]));event.target.value="";}}/>
    <input ref={folderInput} type="file" multiple hidden aria-label="选择知识文件夹" onChange={event=>{importFiles(Array.from(event.target.files??[]));event.target.value="";}}/>
   </div>
   {mode==="graph" ? <p className="knowledge-library-hint">查看知识条目与原文之间的引用关系。</p> :
    <div className="knowledge-library-count" aria-hidden={loading || !!listError}><WorkspaceIcon name="knowledge-base" size={20}/><span>{loading || listError ? "" : `${documents.length} 个文档 · ${documents.reduce((count,item)=>count+item.chunk_count,0)} 个知识片段`}</span></div>}
   {searchMode==="semantic" && mode!=="graph" && <div className="knowledge-index-status">
     <Button size="sm" variant="secondary" onClick={()=>indexing?stopIndex.current=true:void indexDocuments()}>{indexing?"停止后续批次":"建立当前集合语义索引"}</Button>
     {semantic&&!semantic.local&&<span>建立索引时，当前集合的资料片段将交给已配置的向量服务。</span>}
     {incomplete&&<span>部分资料尚未建立当前模型的索引。</span>}{indexInfo&&<span role="status">{indexInfo}</span>}{indexError&&<span role="alert">{indexError}</span>}
   </div>}
   {importing && <div className="knowledge-import-progress"><progress aria-label="资料导入进度" max={imports.progress.total} value={imports.progress.rows.length}/><span role="status">导入已处理 {imports.progress.rows.length} / {imports.progress.total} 个文件</span></div>}
   {removeError && <p role="alert" className="knowledge-library-error">{removeError}</p>}
   <KnowledgeImportDialog
    open={imports.open}
    pickerOpen={importPickerOpen}
    onChooseFiles={()=>fileInput.current?.click()}
    onChooseFolder={()=>folderInput.current?.click()}
    onClose={closeImport}
    importing={importing}
    progress={imports.progress}
    onStop={imports.requestStop}
   />
   <div ref={resultScroll.ref} className="knowledge-library-scroll"><div ref={resultTransition}>
    {mode==="graph" ? <MemoryKnowledgeReferences graphOnly /> :
    resultsLoading ? <p role="status">{searchQuery ? "正在检索…" : "正在读取知识库…"}</p> : resultsError ?
     <ErrorState
      title={searchQuery ? "知识检索失败" : "知识库暂时无法加载"}
      description={resultsError}
      className="break-words"
     />
    : searchQuery ? (
     <section aria-label="知识检索结果">
      {hits.length ? hits.map(hit=><button className="knowledge-search-hit" key={`${hit.document_id}:${hit.start_char}`} onClick={()=>openDocument(undefined,knowledgeSourceParams(anchorForSearchHit(hit)))}><strong>{hit.document_name} · 正文摘录（第 {hit.start_char+1} 个字符起）</strong><p>{hit.content}</p></button>) : <EmptyState title={searchMode==="semantic"&&incomplete?"当前已索引资料中没有结果":"没有匹配的知识内容"}/>}
     </section>
    ) : documents.length ? (
     <div className={`knowledge-documents${mode==="cards"?" knowledge-documents-cards":""}`}>{documents.map(item=><article className="knowledge-document" key={item.id}><FileText size={22}/><button className="knowledge-document-open" onClick={()=>openDocument(item.id)}><strong>{item.name}</strong><span>{item.chunk_count>0?`已建立 ${item.chunk_count} 个文本索引片段`:"无可检索正文"} · 导入于 {new Date(item.created_at).toLocaleDateString()}</span><small className="knowledge-document-folders">{item.char_count.toLocaleString()} 个正文字符 · {item.mime_type}</small>{(membershipByDocument.get(item.id)||[]).filter(membership=>!collectionId||membership.collection_id===collectionId).map(membership=><small className="knowledge-document-folders" key={`${membership.collection_id}:${membership.relative_path}`}>{membership.collection_name} · {membership.relative_path}</small>)}</button><Button size="sm" variant="ghost" aria-label={`移出知识库 ${item.name}`} onClick={()=>{setRemoveError("");setRemove(item);}}><Trash2 size={15}/></Button></article>)}</div>
    ) : <EmptyState icon={<WorkspaceIcon name="knowledge-base" size={28}/>} title="导入第一份知识文档" description="使用上方的导入入口，或将资料拖入此处。"/>}
   </div></div>
  <Modal layout="viewer" open={Boolean(selected)} onClose={()=>openDocument()} title={detail?.document.name??"知识文档"} size="lg" footer={detail&&<>{detail.build_id&&<Button variant="secondary" onClick={()=>{setBuildId(detail.build_id!);openDocument();setBuildOpen(true);}}>查看知识结构与来源</Button>}<Button variant="secondary" onClick={()=>void download()}><Download size={15}/>下载原文件</Button></>}>
   {detailError?<ErrorState title="无法读取资料" description={detailError} onRetry={()=>retryDetail(value=>value+1)}/>:detail?<><label className="knowledge-visibility">资料可见范围
      <select value={detail.visibility??"shared"} disabled={visibilityBusy} onChange={async e=>{
        const value=e.target.value as KnowledgeVisibility, id=detail.document.id;
        setVisibilityBusy(true);setVisibilityError("");
        try{const result=await setKnowledgeVisibility(id,value);setDetail(current=>current?.document.id===id?{...current,visibility:result.visibility}:current);}
        catch(cause){setVisibilityError(message(cause));}finally{setVisibilityBusy(false);}
      }}><option value="library">仅资料库</option><option value="chat">资料库与对话</option><option value="task">资料库与绑定任务</option><option value="shared">资料库、对话与绑定任务</option></select>
      </label>{visibilityError&&<p role="alert">{visibilityError}</p>}<KnowledgeDocumentReader key={detail.document.id} detail={detail} anchor={sourceAnchor}/></>:<p role="status">正在读取文档内容…</p>}
  </Modal>
  <ConfirmDialog open={Boolean(remove)} title="移出资料库" description={`将移除“${remove?.name??""}”的提取正文、切片与索引。原文件保留，引用此资料的知识条目会显示“来源已移除”。`} confirmLabel="移出资料库" tone="danger" onCancel={()=>setRemove(null)} onConfirm={async()=>{if(!remove)return;try{await deleteKnowledge(remove.id);setRemove(null);if(selected===remove.id)openDocument();await refresh();}catch(cause){setRemoveError(message(cause));setRemove(null);}}}/>
  <KnowledgeBuildPanel initialBuildId={buildId} open={buildOpen} onClose={()=>setBuildOpen(false)} onImported={id=>{setBuildOpen(false);openDocument(id);void refresh();}}/>
 <Modal layout="editor" open={newCollectionOpen} onClose={()=>{if(!creatingCollection)setNewCollectionOpen(false);}} title="新建知识集合" footer={<Button disabled={creatingCollection||!collectionName.trim()} onClick={()=>void createCollection()}>{creatingCollection?"创建中…":"创建集合"}</Button>}><Input label="集合名称" value={collectionName} onChange={event=>setCollectionName(event.target.value)} placeholder="例如：项目资料"/>{collectionError&&<p role="alert" className="knowledge-library-error">{collectionError}</p>}</Modal></div></div>;
}
