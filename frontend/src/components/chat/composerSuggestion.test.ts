import { describe, expect, it } from "vitest";
import { composeWithQuotes, insertSuggestion, splitQuotedMessage } from "./composerSuggestion";
import { inspirations } from "./inspirations";

describe("editable chat starters", () => {
  it("quotes only nonempty passages in reading order and normalizes line endings", () => {
    expect(composeWithQuotes("继续解释", ["【原文】\r\n第二行"])).toBe("> 【原文】\n> 第二行\n\n继续解释");
    expect(composeWithQuotes(" 对比 ", ["A", " ", "B\n\nC"])).toBe("> A\n\n> B\n> \n> C\n\n对比");
    expect(composeWithQuotes(" 草稿 ", [])).toBe("草稿");
    expect(composeWithQuotes("", [" A "])).toBe("> A");
  });

  it("keeps explicit parallel commands first and quoted commands inside the excerpt", () => {
    expect(composeWithQuotes("新任务：写周报", ["资料"])).toBe("新任务：> 资料\n\n写周报");
    expect(composeWithQuotes("新任务：", ["资料"])).toBe("新任务：");
    expect(composeWithQuotes("说明", ["新任务：写周报"])).toBe("> 新任务：写周报\n\n说明");
  });

  it("folds quoted passages without hiding plain messages or losing internal paragraphs", () => {
    const quotes = ["第一段\n\n另一行", "第二段"];
    const question = "哪里不同？\n\n请列出依据";
    expect(splitQuotedMessage(composeWithQuotes(question, quotes))).toEqual({ quotes, question });
    for (const text of ["> 5", "> 字符\n继续", "> 只有引用\n\n> 第二段", "普通消息\n\n> 示例"]) {
      expect(splitQuotedMessage(text)).toBeNull();
    }
  });
  it("keeps existing text and selects the field in the new suggestion only", () => {
    const original = "📍【原有笔记】\n";
    const result = insertSuggestion(original, "为【城市】安排两天行程");
    expect(result.value).toBe(original + "为【城市】安排两天行程");
    expect(result.value.slice(result.start, result.end)).toBe("【城市】");
    const windows = insertSuggestion("", "旅行计划\r\n目的地为【城市】");
    expect(windows.value.slice(windows.start, windows.end)).toBe("【城市】");
    expect(windows.value).toBe("旅行计划\n目的地为【城市】");
    expect(insertSuggestion("草稿", "继续")).toMatchObject({ value: "草稿\n继续", start: 5, end: 5 });
  });

  it("swaps only an untouched local template, keeping manual edits and imported text", () => {
    const first = insertSuggestion("草稿", { template: "翻译【原文】" });
    const swap = insertSuggestion(first.value, { template: "精简[文章]" }, first.template);
    expect(swap.value).toBe("草稿\n精简[文章]");
    expect(swap.value.slice(swap.start, swap.end)).toBe("[文章]");
    const edited = insertSuggestion("草稿\n精简前言", { template: "改写【段落】" }, swap.template);
    expect(edited.value).toBe("草稿\n精简前言\n改写【段落】");
    const imported = insertSuggestion(edited.value, "新的资料", edited.template);
    expect(imported.value).toBe(edited.value + "\n新的资料");
    expect(imported.template).toBeUndefined();
  });

  it("gives every prompt a selectable field and full batches of distinct choices", () => {
    for (const group of inspirations) {
      expect(group.prompts.length).toBeGreaterThan(3);
      expect(group.prompts.length % 3).toBe(0);
      expect(new Set(group.prompts.map(item => item.title)).size).toBe(group.prompts.length);
      for (const prompt of group.prompts) {
        const { value, start, end } = insertSuggestion("", { template: prompt.text });
        expect(value.slice(start, end)).toMatch(/^【.+】$/);
      }
    }
  });

  it("keeps explicit parallel work at the beginning without duplicating its prefix", () => {
    const command = { prefix: "新任务：" };
    const first = insertSuggestion("写周报", command);
    expect(first.value).toBe("新任务：写周报");
    expect(insertSuggestion(first.value, command)).toEqual(first);
  });
});
