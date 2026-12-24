import type { Conversation, Message, ProcessToolCall } from "../../types";
import type { ConversationInput, UserInputAnswer } from "../../api/chat";
import { hydratePersistedExecutionRecords, toToolCallRecords } from "./reducer";

export function questionReply(question: Pick<ConversationInput,"title"|"options">, answer: UserInputAnswer) {
  const option = question.options?.find(item => item.id === answer.option_id)?.label;
  const text = [option, answer.text?.trim()].filter(Boolean).join("\n");
  return { title: question.title, answer: text };
}

function savedReply(args: unknown, result: string): Message["reply"] {
  try {
    const question = typeof args === "string" ? JSON.parse(args) : args;
    if (!question?.title) return;
    if (result === "User cancelled the question; action not executed") {
      return { title: question.title, answer: null };
    }
    const answer = JSON.parse(result);
    const reply = questionReply(question,answer);
    if (reply.answer) return reply;
  } catch {
    // Non-answer tool results (invalid questions, skipped calls) stay in the process log.
  }
}

// Some chat templates echo the review envelope. Only project text for a
// dispatched team turn. Keep the model transcript and tool receipt verbatim.
export function teamAnswer(text: string, tools: readonly ProcessToolCall[], streaming = false, question = "") {
  const review = tools.find(tool => tool.toolCallId.startsWith("team-") && tool.name.startsWith("subagent_interaction_"));
  if (!review) return text;
  const answer = reviewText(text, streaming);
  const request = question.trim();
  if (!request || streaming || answer.trim() !== request) return answer;

  // A coordinator can echo the whole question, including the answer to a
  // code-reading task. Use an actual handback, never the user's example.
  const receipt = review.execution;
  if (receipt?.status === "success" && receipt.verificationStatus !== "failed") {
    const task = receipt.args?.task;
    if (typeof task === "string" && task.startsWith(request + "\n")) {
      const suffix = task.slice(request.length).trim();
      const computed = reviewText(suffix, false);
      if (computed !== suffix && suffix.startsWith("本机算术核对结果为")) return "本机复算　" + computed;
    }
    const opinion = reviewText(review.result ?? "", false).trim();
    if (opinion && opinion !== request && opinion !== task) return "成员复核意见\n\n" + opinion;
  }
  return "本轮回复重复了原问题，暂时没有可用的复核结论。";
}

function reviewText(text: string, streaming: boolean) {
  const open = "<tool_response>";
  const close = "</tool_response>";
  let answer = text.trim();
  if (streaming && open.startsWith(answer)) return "";
  if (answer.startsWith(open)) {
    if (answer.endsWith(close)) answer = answer.slice(open.length, -close.length).trim();
    else if (streaming && !answer.includes(close)) {
      answer = answer.slice(open.length).trim();
      const tag = answer.lastIndexOf("<");
      if (tag >= 0 && close.startsWith(answer.slice(tag))) answer = answer.slice(0, tag).trimEnd();
    }
  }
  const evidence = /^本机算术核对结果为\s*(\d+\s*[-+×÷]\s*\d+\s*=\s*-?\d+)。(.*)$/s.exec(answer);
  const instruction = "请核验问题中的数量关系，保留准确数值。";
  if (evidence && (evidence[2] === instruction || (streaming && instruction.startsWith(evidence[2])))) {
    return evidence[1] + "。";
  }
  return answer === text.trim() ? text : answer;
}

/** Projects original protocol rows; source messages and tool results remain intact in storage. */
export function projectConversationMessages(conversation: Conversation): Message[] {
  const execution = new Map(toToolCallRecords(hydratePersistedExecutionRecords(conversation.execution_history, conversation.id)).map(record => [record.toolCallId, record]));
  const output: Message[] = [];
  let group: Message[] = [];
  function flush() {
    if (!group.length) return;
    const user = group.find(message => message.role === "user");
    const calls = new Map<string, ProcessToolCall>();
    const visible: Message[] = [];
    const replies = new Map<string, Message["reply"]>();
    for (const message of group) {
      const reply = message.role === "tool" && message.tool_call_id ? replies.get(message.tool_call_id) : undefined;
      if (reply) visible.push({ ...message, reply });
      else if ((message.role === "user" && message.attachments?.length)
        || (message.content.trim() && (message.role === "user" || message.role === "assistant"))
        || (message.role === "tool" && message.content.startsWith("data:image/"))) {
        visible.push({ ...message, tool_calls: undefined });
      }
      const raw = message.tool_calls as unknown;
      const tools = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!Array.isArray(tools)) continue;
      for (const tool of tools) {
        const id = tool.id || tool.toolCallId;
        if (!id) continue;
        const record = execution.get(id) || (tool.toolCallId ? tool : undefined);
        const result = group.find(row => row.role === "tool" && row.tool_call_id === id)?.content;
        const name = tool.function?.name || tool.name;
        if (name === "ask_user") {
          if (result === undefined && conversation.run_status === "waiting_input") continue;
          const saved = result && savedReply(tool.function?.arguments ?? record?.args, result);
          if (saved) { replies.set(id, saved); continue; }
        }
        calls.set(id, { toolCallId: id, name, arguments: tool.function?.arguments,
          args: record?.args, result: record?.result ?? result, execution: record });
      }
    }
    const reasoning = user && Object.prototype.hasOwnProperty.call(conversation.turn_reasoning || {}, user.id)
      ? conversation.turn_reasoning![user.id]
      : group.map(message => conversation.message_reasoning?.[message.id]).filter(Boolean).join("\n\n");
    if (reasoning || calls.size) {
      let target = [...visible].reverse().find(message => message.role === "assistant");
      if (!target) { target = { id: group.find(message => message.role === "assistant")?.id || `process:${user?.id || group[0].id}`, role: "assistant", content: "", created_at: group[group.length - 1].created_at }; visible.push(target); }
      target.process = { reasoning: reasoning || undefined, tools: [...calls.values()] };
      target.content = teamAnswer(target.content, target.process.tools, false, user?.content);
    }
    output.push(...visible); group = [];
  }
  for (const message of conversation.messages) {
    if (message.role === "user") flush();
    group.push(message);
  }
  flush();
  return output;
}
