import { describe, expect, it } from "vitest";
import { projectConversationMessages, teamAnswer } from "./conversationProcess";
import type { Conversation } from "../../types";
const conversation: Conversation = { id: "c", title: "test", created_at: 1, updated_at: 4, messages: [
  { id: "u", role: "user", content: "read", created_at: 1 },
  { id: "call", role: "assistant", content: "", created_at: 2, tool_calls: JSON.stringify([{ id: "tool", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }]) as unknown as never },
  { id: "result", role: "tool", content: "actual file", tool_call_id: "tool", created_at: 2 },
  { id: "answer", role: "assistant", content: "answer", created_at: 3 },
], message_reasoning: { call: "real provider thinking" }, execution_history: [{ toolCallId: "tool", name: "read_file", args: { path: "a.txt" }, executionStatus: "succeeded", approvalStatus: "not_required", verificationStatus: "passed", sequence: 1, result: "actual file" }] };
describe("conversation process projection", () => {
  it("shows a successful second opinion instead of a verbatim echo, without misrepresenting a failed review", () => {
    const prompt="请解释这个变量，const name = 'Maria';";
    const receipt={toolCallId:"team-code",name:"subagent_interaction_development",args:{task:prompt},status:"success" as const};
    const call={...receipt,execution:receipt,result:"变量 name 的值是 Maria。"};
    expect(teamAnswer(prompt,[call],false,prompt)).toBe("成员复核意见\n\n变量 name 的值是 Maria。");
    expect(teamAnswer(prompt,[{...call,execution:{...receipt,status:"error"}}],false,prompt)).toContain("没有可用");
    expect(teamAnswer(prompt,[{...call,result:prompt}],false,prompt)).toContain("没有可用");
    expect(teamAnswer("回答："+prompt,[call],false,prompt)).toBe("回答："+prompt);
    const task=prompt+"\n本机算术核对结果为 11 - 4 = 7。请核验问题中的数量关系，保留准确数值。";
    expect(teamAnswer(prompt,[{...call,execution:{...receipt,args:{task}}}],false,prompt)).toBe("本机复算　11 - 4 = 7。");
  });
  it("keeps the original transcript but uses the team answer in the conversation and its actions", () => {
    const tool = {toolCallId:"team-review",name:"subagent_interaction_research",args:{},status:"success" as const};
    const raw = "<tool_response>\n本机算术核对结果为 81 ÷ 9 = 9。请核验问题中的数量关系，保留准确数值。</tool_response>";
    const transcript = { ...conversation, messages: [
      conversation.messages[0],
      { ...conversation.messages[1], tool_calls:[tool] },
      { ...conversation.messages[3], content:raw },
    ]};
    expect(projectConversationMessages(transcript)[1].content).toBe("81 ÷ 9 = 9。");
    expect(transcript.messages[2].content).toBe(raw);
    for (let i=1; i<=raw.length; i++) {
      expect(teamAnswer(raw.slice(0,i),[tool],true)).not.toMatch(/<|请核验/);
    }
    expect(teamAnswer(raw,[])).toBe(raw);
    expect(teamAnswer(raw,[{...tool, name:"read_file"}])).toBe(raw);
    expect(teamAnswer("示例 "+raw,[tool])).toBe("示例 "+raw);
    expect(teamAnswer("<tool_response>原文在附件中。</tool_response>",[tool])).toBe("原文在附件中。");
  });
  it("restores actual reasoning and tool lifecycle onto the corresponding answer", () => {
    const messages = projectConversationMessages(conversation);
    expect(messages.map(message => message.id)).toEqual(["u", "answer"]);
    expect(messages[1].process?.reasoning).toBe("real provider thinking");
    expect(messages[1].process?.tools[0].execution?.status).toBe("success");
    expect(messages[1].process?.tools[0].result).toBe("actual file");
  });
  it("retains a reasoning and approval-only turn without inventing an answer", () => {
    const messages = projectConversationMessages({ ...conversation, messages: conversation.messages.slice(0, 2), turn_reasoning: { u: "partial provider stream" } });
    expect(messages[1].content).toBe("");
    expect(messages[1].process?.reasoning).toBe("partial provider stream");
    expect(messages[1].process?.tools[0].toolCallId).toBe("tool");
  });
  it("does not invent thinking or claim an unrecorded tool call succeeded", () => {
    const messages = projectConversationMessages({ ...conversation, message_reasoning: {}, execution_history: [] });
    expect(messages[1].process?.reasoning).toBeUndefined();
    expect(messages[1].process?.tools[0].execution).toBeUndefined();
    expect(messages[1].process?.tools[0].arguments).toBe('{"path":"a.txt"}');
  });
  it("does not expose stored system instructions as chat messages", () => {
    const messages = projectConversationMessages({ ...conversation, messages: [{ id: "system", role: "system", content: "private project instruction", created_at: 0 }, ...conversation.messages] });
    expect(messages.some(message => message.content.includes("private project instruction"))).toBe(false);
    expect(messages.find(message => message.id === "answer")?.process?.reasoning).toBe("real provider thinking");
  });
});
