import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteAnnotation, draftAnnotation, listAnnotations, saveAnnotation, type Annotation,
} from "../../api/annotations";
import { requestResult } from "../../api/transport";
import { excerpt, findAnchor, nearbyContext } from "./annotationRange";
import { annotationError } from "./AnnotationEditor";

vi.mock("../../api/transport", () => ({requestResult: vi.fn()}));
afterEach(() => {vi.clearAllMocks();});

const anchor = {message_id: "m", quote: "相加", start: 6, end: 8};
const content = {body: "只有同型矩阵才可相加", origin: "user", sync_memory: false} as const;
const existing: Annotation = {...anchor, ...content, id: "n/1", conversation_id: "c/1", revision: 5, memory_id: null};

describe("selection anchors", () => {
  it("uses UTF-16 offsets to distinguish repeated text after an emoji", () => {
    expect(findAnchor("📖相加，再相加", anchor)).toBe(6);
    expect(findAnchor("📖相加，再相加", {...anchor, start: 0, end: 2})).toBe(-1);
  });
  it("reanchors unique text and declines to mark unrelated content", () => {
    expect(findAnchor("矩阵相加", anchor)).toBe(2);
    expect(findAnchor("数乘", anchor)).toBe(-1);
  });
  it("counts Unicode scalars and enforces the smaller combined memory budget only for opt-in", () => {
    const quote = "📖".repeat(1500);
    expect(annotationError(quote, "和".repeat(450), true)).toBe("");
    expect(annotationError(quote + "和", "少", false)).toContain("1500");
    expect(annotationError("短", quote + "和", false)).toContain("1500");
    expect(annotationError(quote, "和".repeat(451), false)).toBe("");
    expect(annotationError(quote, "和".repeat(451), true)).toContain("1950");
  });
});

describe("annotation transport", () => {
  const path = "/api/conversations/c%2F1/annotations";
  it("sends only the requested quote, source id and instruction for an AI draft even on edit", async () => {
    await draftAnnotation("c/1", existing, "  举例  ");
    expect(requestResult).toHaveBeenCalledExactlyOnceWith("POST", path + "/draft",
      {message_id: "m", quote: anchor.quote, instruction: "举例"});
  });
  it("sends local context only for AI generation, never when saving the excerpt", async () => {
    const context = {before:"本题将行列对齐，", after:"即可得到和。"};
    await draftAnnotation("c/1", existing, "举例", context);
    await saveAnnotation("c/1", anchor, content);
    expect(vi.mocked(requestResult).mock.calls).toEqual([
      ["POST", path + "/draft", {message_id:"m", quote:anchor.quote, instruction:"举例", context}],
      ["POST", path, {...anchor, ...content}],
    ]);
  });
  it("keeps manual and AI drafts separate from memory until saved with opt-in", async () => {
    await listAnnotations("c/1");
    await saveAnnotation("c/1", anchor, content);
    await saveAnnotation("c/1", anchor, {...content, sync_memory: true, origin: "ai"});
    expect(vi.mocked(requestResult).mock.calls).toEqual([
      ["GET", path], ["POST", path, {...anchor, ...content}],
      ["POST", path, {...anchor, ...content, sync_memory: true, origin: "ai"}],
    ]);
  });
  it("edits and deletes only the expected revision, with no mutable anchor or memory id in the body", async () => {
    const conflict = {ok: false, status: 409, error: "版本冲突"} as const;
    vi.mocked(requestResult).mockResolvedValueOnce(conflict);
    expect(await saveAnnotation("c/1", existing, content, existing)).toEqual(conflict);
    await deleteAnnotation(existing);
    expect(vi.mocked(requestResult).mock.calls).toEqual([
      ["PUT", path + "/n%2F1", {...content, expected_revision: 5}],
      ["DELETE", path + "/n%2F1?expected_revision=5"],
    ]);
  });
});

describe("annotation context", () => {
  function paragraphs(...lines: string[]) {
    let offset = 0;
    const blocks = lines.map(line => {
      const start = offset;
      offset += line.length;
      return {start, end:offset, tag:"P", passage:0};
    });
    return {blocks, text:lines.join(""), equations:[]};
  }
  const word = (quote:string, start:number) => ({message_id:"m", start, end:start+quote.length, quote});
  it("disambiguates a repeated selection without sending distant paragraphs", () => {
    const index = paragraphs("账号信息", "线性回归的", "偏差", "指预测的系统误差。", "电路的偏差");
    expect(nearbyContext(index, word("偏差",9))).toEqual({before:"线性回归的", after:"指预测的系统误差。"});
    expect(nearbyContext(index, word("偏差",0))).toBeUndefined();
  });
  it("keeps adjacent headings, source snippets and independent passages separate", () => {
    const index = paragraphs("引文", "解释术语的意思", "另一节");
    index.blocks[0].passage = 1;
    index.blocks[2].tag = "H2";
    expect(nearbyContext(index, word("术语",4))).toEqual({before:"解释",after:"的意思"});
    index.blocks[2].tag = "PRE";
    expect(nearbyContext(index, word("术语",4))).toEqual({before:"解释",after:"的意思"});
  });
  it("bounds surrounding text in Unicode characters without breaking supplementary characters", () => {
    const side = "📖".repeat(300);
    const index = paragraphs(side + "术语" + side);
    const context = nearbyContext(index, word("术语",600));
    expect(context).toEqual({before:side.slice(0,560),after:side.slice(0,560)});
  });
  it("retains the source for an entire expression, legacy layout glyphs and a single symbol", () => {
    const source = String.raw`C_{ij}=\sum a_{ik}b_{kj}`;
    const visible = "Cij=∑aikbkj";
    const head = "矩阵乘法";
    const start = head.length, end = start + visible.length;
    const index = {...paragraphs(head,visible,"第 i 行与第 j 列"),equations:[{start,end,source}]};
    expect(excerpt(index, start, end)).toBe(source);
    const expected = {before:head,after:"第 i 行与第 j 列",formula:source};
    expect(nearbyContext(index, word("i",start+1))).toEqual(expected);
    expect(nearbyContext(index, word(visible,start))).toEqual(expected);
    expect(nearbyContext(index, {...anchor,start,end,quote:source})).toEqual(expected);
    expect(nearbyContext(index, word("行",end+4))?.before).toContain(source);
  });
});
