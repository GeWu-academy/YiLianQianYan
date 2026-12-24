import { describe, expect, it } from "vitest";
import { adaptiveDepth, approvalModes, supportsThinking, availableThinkingModes, buildChatRequestOptions } from "./chatRequestOptions";
describe("composer request options", () => {
  it("deepens supported complex turns while preserving quick replies and explicit choices",()=>{
    const supported=availableThinkingModes("deepseek","deepseek-v4-flash");
    expect(adaptiveDepth("分析根因并回归",supported,"standard",true)).toBe("thinking");
    expect(adaptiveDepth("一句话解释根因",supported,"standard",true)).toBe("standard");
    expect(adaptiveDepth("排查编译错误",supported,"light",false)).toBe("light");
    expect(adaptiveDepth("详细排查",["standard"],"thinking",true)).toBe("standard");
    expect(adaptiveDepth("早上好",supported,"standard",true)).toBe("standard");
    for(const text of ["机器学习有哪些回归，详细的讲解下呢","用一个例子一步步讲清楚","上面太简略了，再展开讲讲","请详细讲讲正则化怎么选"]) {
      expect(adaptiveDepth(text,supported,"standard",true),text).toBe("thinking");
    }
    expect(adaptiveDepth("不需要详细讲解，给我一句话",supported,"thinking",true)).toBe("standard");
    expect(adaptiveDepth("不用展开讲，只列名称",supported,"thinking",true)).toBe("standard");
    expect(adaptiveDepth("详细讲解",supported,"standard",false)).toBe("standard");
  });
  it("uses the three approval modes with persisted protocol values", () => {
    expect(approvalModes.map(mode => mode.label)).toEqual(["完全审批", "部分审批", "完全权限"]);
    expect(approvalModes.map(mode => mode.value)).toEqual(["full_approval", "partial_approval", "full_access"]);
  });
  it("distinguishes an adaptive suggestion from an explicit user choice",()=>{
    expect(buildChatRequestOptions("", "thinking", "work", undefined, true)).toMatchObject({automatic_thinking:true,thinking_mode:"thinking"});
    expect(buildChatRequestOptions("", "thinking", "auto", undefined, false)).not.toHaveProperty("automatic_thinking");
  });
  it("sends an explicit model profile and thinking choice", () => {
    expect(buildChatRequestOptions("profile-42", "thinking")).toEqual({ model_profile_id: "profile-42", thinking_mode: "thinking" });
    expect(buildChatRequestOptions("", "standard")).toEqual({ thinking_mode: "standard" });
  });
  it("sends the selected workspace mode as an explicit request option", () => {
    expect(buildChatRequestOptions("", "standard", "create")).toEqual({ thinking_mode: "standard", workspace_mode: "create" });
  });
  it("only exposes thinking for supported provider protocols", () => {
    expect(supportsThinking("deepseek", "deepseek-v4-flash")).toBe(true);
    expect(supportsThinking("openai", "gpt-5.4")).toBe(true);
    expect(supportsThinking("openai", "gpt-4o")).toBe(false);
    expect(supportsThinking("custom", "unknown")).toBe(false);
  });
  it("selects the real effort levels available for a turn", () => {
    expect(availableThinkingModes("openai", "gpt-5.4")).toEqual(["standard", "light", "balanced", "thinking"]);
    expect(availableThinkingModes("deepseek", "deepseek-v4-pro")).toEqual(["standard", "light", "thinking", "maximum"]);
    expect(availableThinkingModes("deepseek", "deepseek-reasoner")).toEqual(["standard", "thinking"]);
    expect(availableThinkingModes("openai", "gpt-4o")).toEqual(["standard"]);
    expect(buildChatRequestOptions("model", "balanced")).toEqual({ model_profile_id: "model", thinking_mode: "balanced" });
  });
});
