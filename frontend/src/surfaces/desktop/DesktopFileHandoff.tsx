import { useEffect, useRef, useState, type RefObject } from "react";
import { Files, Paperclip } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { createConversation } from "../../api/conversations";
import { getResourcePreview, uploadResource } from "../../api/resources";
import { Button, Modal } from "../../components/ui";
import { AttachmentQueue, type Attachment } from "../../features/resources/attachmentQueue";
import ResourceAttachments from "../../features/resources/ResourceAttachments";
import { isNativeDesktop, openDesktopWindow } from "./desktopWindows";

export default function DesktopFileHandoff({surface, blocked, text, onTransferred}: {
  surface: RefObject<HTMLElement>; blocked:boolean; text:string; onTransferred:()=>void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const queue = useRef<AttachmentQueue | null>(null);
  const conversation = useRef<string | null>(null);
  const pending = useRef(false);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [dragging,setDragging] = useState(false);
  const [items,setItems] = useState<Attachment[]>([]);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);

  function add(files:File[]) {
    if (!files.length || pending.current) return;
    if (!queue.current) {
      const next = new AttachmentQueue({upload:uploadResource, preview:getResourcePreview, changed:()=>setItems(next.snapshot())});
      queue.current=next;
    }
    setOpen(true);
    setError("");
    try {
      queue.current.add(files);
      void queue.current.process();
    } catch (cause) { setError(String(cause instanceof Error ? cause.message : cause)); }
  }
  function clear() {
    queue.current?.dispose();
    queue.current=null;
    conversation.current=null;
    setItems([]);setOpen(false);setError("");
  }
  useEffect(()=>()=>{queue.current?.dispose();},[]);
  useEffect(()=>{
    const node=surface.current;
    if (!node || blocked || open) return;
    let depth=0;
    const hasFiles=(event:DragEvent)=>event.dataTransfer?.types.includes("Files");
    const enter=(event:DragEvent)=>{if(hasFiles(event)){event.preventDefault();depth++;setDragging(true);}};
    const over=(event:DragEvent)=>{if(hasFiles(event)&&event.dataTransfer){event.preventDefault();event.dataTransfer.dropEffect="copy";}};
    const leave=(event:DragEvent)=>{if(hasFiles(event)&&--depth<=0){depth=0;setDragging(false);}};
    const drop=(event:DragEvent)=>{if(!hasFiles(event))return; event.preventDefault();depth=0;setDragging(false);add(Array.from(event.dataTransfer!.files));};
    node.addEventListener("dragenter",enter);node.addEventListener("dragover",over);node.addEventListener("dragleave",leave);node.addEventListener("drop",drop);
    return ()=>{node.removeEventListener("dragenter",enter);node.removeEventListener("dragover",over);node.removeEventListener("dragleave",leave);node.removeEventListener("drop",drop);setDragging(false);};
  },[surface,blocked,open]);

  const active=items.filter(item=>item.state!=="removed");
  const ready=active.length>0 && active.every(item=>item.state==="ready");
  async function start() {
    if (!ready || pending.current) return;
    pending.current=true;setBusy(true);setError("");
    try {
      const resources=active.map(item=>({id:item.resourceId!,name:item.name}));
      const id=conversation.current ?? (await createConversation(resources[0].name,{useDefaultWorkspace:true})).id;
      conversation.current=id;
      const route="/chat/"+encodeURIComponent(id);
      const state={ desktopFileDraft: {conversationId:id, resources, text} };
      if (isNativeDesktop()) await openDesktopWindow(route,state);
      else navigate(route,{state});
      onTransferred();
      clear();
    } catch(cause) {setError(cause instanceof Error ? cause.message : String(cause));}
    finally {pending.current=false;setBusy(false);}
  }
  return <>
    <button type="button" className="lake-attach" aria-label="带文件聊天" onClick={()=>picker.current?.click()} title="选择文件，或把文件拖到桌面"><Paperclip size={16}/><span>带文件聊天</span></button>
    <input ref={picker} hidden type="file" multiple aria-label="选择聊天文件" onChange={e=>{add(Array.from(e.target.files??[]));e.target.value="";}}/>
    {dragging && <div className="desk-file-target" role="status"><Files size={34}/>松开文件，带入对话</div>}
    <Modal open={open} onClose={clear} closeDisabled={busy} title="带文件聊天" layout="editor" footer={<>
      <Button variant="secondary" disabled={busy} onClick={clear}>取消</Button>
      <Button loading={busy} disabled={!ready || busy} onClick={()=>void start()}>打开聊天草稿</Button></>}>
      {text && <p className="lake-attachment-message">{text}</p>}
      <ResourceAttachments items={active} disabled={busy} onRemove={id=>queue.current?.remove(id)} onRetry={id=>{void queue.current?.retry(id);}}/>
      <Button variant="ghost" disabled={busy} onClick={()=>picker.current?.click()}>继续选文件</Button>
      {error && <p role="alert">{error}</p>}
    </Modal>
  </>;
}
