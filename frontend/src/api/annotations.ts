import { requestResult } from "./transport";

export type AnnotationAnchor = { message_id: string; start: number; end: number; quote: string };
export type AnnotationContext = {before: string; after: string; formula?: string};
export type AnnotationContent = { body: string; sync_memory: boolean; origin: "user" | "ai" };
export type Annotation = AnnotationAnchor & AnnotationContent & {
  id: string;
  conversation_id: string;
  revision: number;
  memory_id: string | null;
};

const base = (conversation: string) => `/api/conversations/${encodeURIComponent(conversation)}/annotations`;
const item = (note: Annotation) => `${base(note.conversation_id)}/${encodeURIComponent(note.id)}`;

export const listAnnotations = (conversation: string) => requestResult<Annotation[]>("GET", base(conversation));
export const draftAnnotation = (conversation: string, {message_id, quote}: AnnotationAnchor,
  instruction?: string, context?: AnnotationContext) =>
  requestResult<{note: string}>("POST", base(conversation) + "/draft", {
    message_id, quote, instruction: instruction?.trim() || undefined, ...(context && {context}),
  });

export function saveAnnotation(conversation: string, anchor: AnnotationAnchor, content: AnnotationContent, previous?: Annotation) {
  return previous
    ? requestResult<Annotation>("PUT", item(previous), {...content, expected_revision: previous.revision})
    : requestResult<Annotation>("POST", base(conversation), {...anchor, ...content});
}

export const deleteAnnotation = (note: Annotation) =>
  requestResult<{deleted: boolean}>("DELETE", item(note) + "?expected_revision=" + note.revision);
