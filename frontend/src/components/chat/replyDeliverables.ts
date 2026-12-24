import type { AttachmentReference, Message } from "../../types";

export type ReplyAttachment = AttachmentReference & { interactivePage?: true };

// Only actual tool results can introduce a resource. Model text and arguments
// may describe a file that was never created or approved.
export function replyDeliverables(message: Message): ReplyAttachment[] {
  if (message.role !== "assistant") return [];
  const files = new Map<string, ReplyAttachment>((message.attachments ?? []).map(file => [file.id, file]));
  for (const tool of message.process?.tools ?? []) {
    if (tool.name !== "create_document") continue;
    const execution=tool.execution;
    if (execution && (execution.status !== "success" || execution.verificationStatus === "failed" ||
        execution.approvalStatus && !["approved","not_required"].includes(execution.approvalStatus))) continue;
    for (const raw of [tool.result, execution?.result]) {
      if (!raw?.trimStart().startsWith("{")) continue;
      try {
        const {kind,resource_id:id,name,size,mime_type,verified}=JSON.parse(raw);
        if (kind !== "word_document" && kind !== "interactive_page") continue;
        if (typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim()) continue;
        const inline = kind==="interactive_page" && verified===true && mime_type==="text/html"
          && /^res-[a-z0-9-]+$/i.test(id) && /\.html?$/i.test(name);
        if (inline || !files.has(id)) files.set(id,{id,name,
          ...(inline ? {interactivePage:true} : {}),
          size:Number.isSafeInteger(size)&&size>=0?size:undefined,
          mime_type:typeof mime_type==="string"?mime_type:undefined,
        });
        break;
      } catch { /* The execution may contain the complete, untruncated receipt. */ }
    }
  }
  return Array.from(files.values());
}

export function pageQuote(file:AttachmentReference,values="") {
  const title=file.name.replace(/\.html?$/i,"").replace(/[《》\[\]\r\n]/g," ").trim();
  return "互动网页《"+title+"》 [页面引用："+file.id+"]"+(values?"\n当前演示值："+values:"");
}

// An edit has one target. A second click replaces its draft snapshot while
// keeping the user's other quoted text and the unsent question intact.
export function addQuote(current:string[], excerpt:string) {
  if (!excerpt || current.includes(excerpt)) return current;
  const retained = quoteLabel(excerpt)===excerpt ? current : current.filter(text=>quoteLabel(text)===text);
  return [...retained,excerpt];
}

export function quoteLabel(text:string) {
  return text.replace(/^(互动网页《[^《》\r\n]+》) \[页面引用：res-[a-z0-9-]+\](\n当前演示值：[^\r\n]*)?$/i,"$1$2");
}
