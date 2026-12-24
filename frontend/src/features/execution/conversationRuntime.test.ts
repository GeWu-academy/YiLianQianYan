import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConversationRuntime } from "./conversationRuntime";
import { answerSession, type AnswerSession } from "./answerSession";
import type { AgentEvent } from "../../api/chat";
import type { ConversationInput } from "../../api/chat";
import type { Conversation } from "../../types";
import { MessageMutationError, type MessageMutationResult, type MessageRollbackResult } from "../../api/conversations";
import type { PendingApproval } from "../../types/approval";

const approval: PendingApproval = {
  approval_id: "approval", conversation_id: "a", tool_call_id: "call", tool_name: "bash",
  arguments: { command: "echo approved" }, risk_level: "high", reason: "run command",
  status: "pending", created_at: "", expires_at: "",
};
const conversation = (status: Conversation["run_status"]): Conversation => ({
  id: "a", title: "A", messages: [], execution_history: [], created_at: 1, updated_at: 2,
  run_status: status,
});

function setup(initial = conversation("idle"), drafts?:()=>Promise<AnswerSession|undefined>) {
  let emit: (event: AgentEvent) => void = () => undefined;
  const load = vi.fn(async () => initial);
  const pending = vi.fn(async (): Promise<PendingApproval[]> => []);
  const lookup = vi.fn(async (): Promise<PendingApproval | null> => null);
  const setMode = vi.fn(async (_id: string, mode: "auto" | "chat" | "work" | "create") => ({ mode }));
  const decide = vi.fn(async (_id: string, _conv: string | null, cb: (event: AgentEvent) => void) => {
    emit = cb;
  });
  const send = vi.fn((_text: string, _id: string | null, cb: (event: AgentEvent) => void) => { emit = cb; return new AbortController(); });
  const rollback = vi.fn(async (_id: string, _message: string): Promise<MessageRollbackResult> => ({ conversation: initial, deleted_message_ids: [], removed_protocol_count: 0, draft: { text: "", resources: [], resource_scope: "conversation" } }));
  const deleteMessage = vi.fn(async (_id: string, _message: string): Promise<MessageMutationResult> => ({ conversation: initial, deleted_message_ids: [], removed_protocol_count: 0 }));
  let inputs: ConversationInput[] = [];
  const answerInput = vi.fn((_question: string, _answer: { revision: number }, cb: (event: AgentEvent) => void, _conversation: string) => { emit = cb; return new AbortController(); });
  const stop = vi.fn(async (): Promise<{status:string;error?:string}|undefined> => undefined);
  const runtime = createConversationRuntime({
    listConversationInputs: vi.fn(async () => inputs),
    answerConversationInput: answerInput, answerSession:drafts,
    loadConversation: load, listPendingApprovals: pending, getApproval: lookup, setWorkspaceMode: setMode,
    rollbackMessage: rollback, deleteMessage,
    sendMessage: send,
    approveAction: decide, rejectAction: decide, stopGeneration: stop,
  });
  return { runtime, load, pending, lookup, decide, setMode, send, rollback, deleteMessage, answerInput, stop, setInputs: (value: ConversationInput[]) => { inputs = value; }, emit: (event: Omit<AgentEvent, "conversation_id">) => emit({ conversation_id: "a", ...event }) };
}

describe("conversation runtime ownership", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  it("shows recovery timing only for the active retry", () => {
    const { runtime, emit } = setup();
    runtime.send("a","修复并验证");
    emit({ type:"recovery_scheduled", args:{attempt:2,delay_seconds:20} });
    expect(runtime.snapshot("a").recoveryNotice).toContain("20 秒");
    expect(runtime.snapshot("b").recoveryNotice).toBeUndefined();
    emit({ type:"recovery_resuming" });
    expect(runtime.snapshot("a").recoveryNotice).toContain("继续执行");
    emit({ type:"done" });
    expect(runtime.snapshot("a").recoveryNotice).toBeUndefined();
  });
  it("keeps tool exclusions scoped to the matching conversation and clears them on the next request", () => {
    const { runtime, emit } = setup();
    runtime.send("a", "添加待办，归还图书");
    const route = {
      workflow_id:"agenda",workflow_label:"今日计划",workflow_source:"auto" as const,
      available_tools: ["schedule_todo"], reasons: ["agenda_write"],
      unavailable_tool_reasons: { bash: "本轮只添加待办，无需使用此工具。" },
    };
    emit({ type: "interaction_route", ...route });
    expect(runtime.snapshot("a").interaction).toMatchObject(route);
    expect(runtime.snapshot("b").interaction).toBeNull();
    emit({ type: "done" });
    expect(runtime.snapshot("a").interaction).toMatchObject(route);
    runtime.send("a", "改成聊天");
    expect(runtime.snapshot("a").interaction).toBeNull();
    emit({ type: "interaction_route", available_tools: [] });
    expect(runtime.snapshot("a").interaction?.available_tools).toEqual([]);
    expect(runtime.snapshot("a").interaction?.unavailable_tool_reasons).toBeUndefined();
  });
  it("keeps the original role but updates tools after a read-only supplement",()=>{
    const {runtime,emit}=setup();
    runtime.send("a","修改 notes.txt");
    emit({type:"interaction_route",scope:"work",role_label:"通用工作",available_tools:["edit_file","read_file"]});
    emit({type:"interaction_route",scope:"read",reasons:["steering_read_only"],available_tools:["read_file"]});
    const turn=runtime.snapshot("a").interaction;
    expect(turn?.role_label).toBe("通用工作");
    expect(turn?.available_tools).toEqual(["read_file"]);
    expect(turn?.unavailable_tool_reasons?.edit_file).toContain("只读");
  });
  it("does not present an older tool list for a request started in another window", async () => {
    const user = { id: "one", role: "user", content: "启动计算器", created_at: 1 };
    const { runtime, emit, load } = setup({ ...conversation("completed"), messages: [user] });
    runtime.send("a", user.content);
    emit({ type: "connected", user_message_id: user.id });
    emit({ type: "interaction_route", available_tools: ["open_application"] });
    emit({ type: "done" });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").interaction?.available_tools).toEqual(["open_application"]);
    load.mockResolvedValue({ ...conversation("completed"), messages: [user, { ...user, id: "two" }] });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").interaction).toBeNull();
  });
  it("publishes distinct chat activity through a reply, confirmation pause and resumed result", async () => {
    const { runtime, emit, pending, decide } = setup();
    const listener = vi.fn();
    runtime.subscribeActivity(listener);
    runtime.send("a", "看看运行情况");
    emit({ type: "token", token: "收到" });
    emit({ type: "token", token: "，正在检查" });
    pending.mockResolvedValue([approval]);
    emit({ type: "approval_required", approval_id: approval.approval_id });
    emit({ type: "stream_end" });
    expect(listener.mock.calls.flat()).toEqual(["thinking", "speaking", "waiting"]);
    decide.mockImplementationOnce(async (_id, _conversationId, callback) => {
      callback({ type: "done", conversation_id: "a", message_id: "result", result: "完成" });
    });
    await runtime.decide(approval, "approve");
    expect(listener.mock.calls.flat()).toEqual(["thinking", "speaking", "waiting", "thinking", "succeeded"]);
  });
  it("uses persisted run status after an EOF without a terminal event", async () => {
    const { runtime, emit, load } = setup(conversation("running"));
    const listener = vi.fn();
    runtime.subscribeActivity(listener);
    runtime.send("a", "开始");
    emit({ type: "connected" });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(listener.mock.calls.flat()).toEqual(["thinking"]);
    load.mockResolvedValue(conversation("completed"));
    await runtime.refresh("a");
    expect(listener.mock.calls.flat()).toEqual(["thinking", "succeeded"]);
  });
  it("keeps a terminal reaction when the reply stream closes", () => {
    const { runtime, emit } = setup();
    const listener = vi.fn();
    runtime.subscribeActivity(listener);
    runtime.send("a", "开始");
    emit({ type: "done", message_id: "reply", result: "完成" });
    emit({ type: "stream_end" });
    expect(listener.mock.calls.flat()).toEqual(["thinking", "succeeded"]);
  });
  it("uses the complete server answer instead of earlier streamed text", () => {
    const { runtime, emit } = setup();
    runtime.send("a", "详细说一下");
    emit({ type: "token", token: "我先查看资料。" });
    emit({ type: "token", token: "最终段落的开头" });
    emit({ type: "done", message_id: "reply", result: "完整答复。\n\n## 第二部分\n末尾内容。" });
    const messages = runtime.snapshot("a").messages;
    expect(messages[messages.length - 1].content).toBe("完整答复。\n\n## 第二部分\n末尾内容。");
  });
  it("keeps the accepted reply when the model pool retries the continuation", () => {
    const { runtime, emit } = setup();
    runtime.send("a", "写长文");
    emit({ type: "token", token: "第一部分" });
    emit({ type: "reply_checkpoint", result: "第一部分" });
    emit({ type: "token", token: "不完整的候选续写" });
    emit({ type: "model_route", phase: "switched", replace_content: true });
    emit({ type: "token", token: "和后续正文" });
    expect(runtime.snapshot("a").run.content).toBe("第一部分和后续正文");
  });
  it("aligns the optimistic user bubble with the accepted server message identity", () => {
    const { runtime, emit } = setup();
    runtime.send("a", "查看系统服务");
    emit({ type: "connected", user_message_id: "accepted-user" });
    expect(runtime.snapshot("a").messages).toHaveLength(1);
    expect(runtime.snapshot("a").messages[0].id).toBe("accepted-user");
  });

  it("waits for authoritative deletion and retains other visible messages", async () => {
    const user = { id: "user", role: "user", content: "问题", created_at: 1 };
    const reply = { id: "reply", role: "assistant", content: "回答", created_at: 2 };
    const before: Conversation = { ...conversation("completed"), messages: [user, reply] };
    const after: Conversation = { ...before, messages: [user] };
    const { runtime, load, deleteMessage } = setup(before);
    await runtime.refresh("a");
    let resolve!: (value: MessageMutationResult) => void;
    deleteMessage.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const deleting = runtime.deleteMessage("a", "reply");
    expect(runtime.snapshot("a").messages.map((message) => message.id)).toEqual(["user", "reply"]);
    expect(runtime.send("a", "并发发送")).toBe(false);
    load.mockResolvedValue(after);
    resolve({ conversation: after, deleted_message_ids: ["reply"], removed_protocol_count: 0 });
    await deleting;
    expect(runtime.snapshot("a").messages.map((message) => message.id)).toEqual(["user"]);
    expect(runtime.snapshot("a").historyMutation).toBeNull();
  });

  it("returns the server rollback draft and does not widen an invalid history rollback", async () => {
    const user = { id: "user", role: "user", content: "问题", created_at: 1 };
    const before: Conversation = { ...conversation("failed"), messages: [user], run_error: "provider failure" };
    const { runtime, load, rollback } = setup(before);
    await runtime.refresh("a");
    rollback.mockRejectedValueOnce(new MessageMutationError("更早的工具记录不完整", { code: "chat_history_protocol_invalid", affected_user_message_id: "earlier-user" }));
    await expect(runtime.rollback("a", "user")).rejects.toThrow("更早的工具记录不完整");
    expect(runtime.snapshot("a").messages[0].id).toBe("user");
    expect(runtime.snapshot("a").affectedUserMessageId).toBe("earlier-user");
    expect(rollback).toHaveBeenCalledTimes(1);
    const after = conversation("idle");
    const draft = { text: "问题", resources: [{ id: "resource", name: "资料.txt" }], resource_scope: "conversation" as const };
    rollback.mockResolvedValueOnce({ conversation: after, deleted_message_ids: ["user"], removed_protocol_count: 0, draft });
    load.mockResolvedValue(after);
    await expect(runtime.rollback("a", "user")).resolves.toMatchObject({ draft });
    expect(runtime.snapshot("a").messages).toEqual([]);
    expect(runtime.snapshot("a").affectedUserMessageId).toBeNull();
  });
  it("does not select an older persisted message for retry after HTTP admission rejects a new draft", async () => {
    const previous: Conversation = { ...conversation("completed"), messages: [{ id: "previous-user", role: "user", content: "以前的问题", created_at: 1 }] };
    const { runtime, emit } = setup(previous);
    await runtime.refresh("a");
    runtime.send("a", "尚未被接受的新问题");
    emit({ type: "error", error: "HTTP 400", request_rejected: true });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").retryMessageId).toBeNull();
    expect(runtime.snapshot("a").lastSubmittedText).toBe("尚未被接受的新问题");
    expect(runtime.snapshot("a").messages.map((message) => message.id)).toEqual(["previous-user"]);
  });

  it("retains the exact rejected attachment-only request and options without selecting old history", async () => {
    const previous = { ...conversation("completed"), messages: [{ id: "old", role: "user", content: "old question", created_at: 1 }] };
    const { runtime, emit } = setup(previous);
    await runtime.refresh("a");
    const attachments = [{ id: "resource", name: "image.png", mime_type: "image/png" }];
    runtime.send("a", "", "workflow", { model_profile_id: "chosen", thinking_mode: "thinking", workspace_mode: "work", resource_ids: ["resource"] }, attachments);
    emit({ type: "error", error: "rejected", request_rejected: true });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").retryMessageId).toBeNull();
    expect(runtime.snapshot("a").lastSubmission).toEqual({ text: "", workflowId: "workflow", options: { model_profile_id: "chosen", thinking_mode: "thinking", workspace_mode: "work", resource_ids: ["resource"] }, attachments });
  });
  it("retains an unaccepted new request after pre-connection failure and older failed history", async () => {
    const previous = { ...conversation("failed"), messages: [{ id: "old", role: "user", content: "old question", created_at: 1 }] };
    const { runtime, emit } = setup(previous);
    await runtime.refresh("a");
    runtime.send("a", "new question");
    emit({ type: "error", error: "connection failed" });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").retryMessageId).toBeNull();
    expect(runtime.snapshot("a").lastSubmission?.text).toBe("new question");
  });
  it("reconstructs a persisted attachment-only failed message for explicit retry after reload", async () => {
    const { runtime } = setup({ ...conversation("failed"), messages: [{ id: "failed-user", role: "user", content: "", attachments: [{ id: "resource", name: "photo.png" }], created_at: 1 }] });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").retryMessageId).toBe("failed-user");
    expect(runtime.snapshot("a").lastSubmission?.attachments[0].id).toBe("resource");
  });
  it("identifies the failed persisted user message for retry after reloading", async () => {
    const { runtime } = setup({ ...conversation("failed"), run_error: "provider rejected", messages: [{ id: "failed-user", role: "user", content: "查看系统服务", created_at: 1 }] });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").retryMessageId).toBe("failed-user");
  });
  it("returns to the same question after refresh without crossing profiles or submitting a restored draft",async()=>{
    const q:ConversationInput={ question_id:"q", conversation_id:"a",run_id:"turn",tool_call_id:"ask",title:"何时？",
      kind:"single_choice",options:[{id:"am",label:"上午",description:""}],allow_text:true,status:"pending",revision:1,answer:null,created_at:1,resolved_at:null };
    const saved=new Map<string,string>();
    const storage={ getItem:(k:string)=>saved.get(k)??null, setItem:(k:string,v:string)=>{saved.set(k,v);}, removeItem:(k:string)=>{saved.delete(k);} };
    const owner=answerSession(storage,"active","1");
    const a=setup(conversation("waiting_input"),async()=>owner);
    a.setInputs([q]);await a.runtime.refresh("a");
    const draft={revision:1,text:"只安排一次",option_id:"am"};
    a.runtime.editAnswer("a",q,draft);
    expect(a.runtime.snapshot("b").answerDraft).toBeUndefined();
    expect(answerSession(storage,"other","1").read(q)).toBeUndefined();
    expect(answerSession(storage,"active","2").read(q)).toBeUndefined();
    for(const patch of [{run_id:"other"},{tool_call_id:"another"},{question_id:"next"},{revision:2}])
      expect(owner.read({...q,...patch})).toBeUndefined();
    const fresh=setup(conversation("waiting_input"),async()=>owner);
    fresh.setInputs([q]);await fresh.runtime.refresh("a");
    expect(fresh.runtime.snapshot("a").answerDraft).toEqual(draft);
    expect(fresh.answerInput).not.toHaveBeenCalled();
    expect(fresh.runtime.answer("a",{...q,run_id:"other"},draft)).toBe(false);
    expect(fresh.runtime.answer("a",q,draft)).toBe(true);
    fresh.emit({type:"user_input_resolved",args:{question_id:"q",run_id:"other"}});
    expect(fresh.runtime.snapshot("a").answerDraft).toEqual(draft);
    fresh.emit({type:"user_input_resolved",args:{question_id:"q",run_id:"turn"}});
    expect(saved.size).toBe(0);
    fresh.emit({type:"stream_end"});
    await fresh.runtime.refresh("a");
    expect(fresh.runtime.snapshot("a").pendingInputs).toEqual([]);
  });
  it("retains the answer after a synchronous transport failure and allows one retry",async()=>{
    const q:ConversationInput={question_id:"q",run_id:"turn",conversation_id:"a",tool_call_id:"ask",title:"何时？",kind:"text",
      options:[],allow_text:true,status:"pending",revision:1,answer:null,created_at:1,resolved_at:null};
    const {runtime,answerInput,setInputs}=setup(conversation("waiting_input"));
    setInputs([q]);await runtime.refresh("a");
    answerInput.mockImplementationOnce(()=>{throw new Error("连接暂不可用");});
    const draft={revision:1,text:"下周三"};
    expect(runtime.answer("a",q,draft)).toBe(false);
    await runtime.refresh("a");
    expect(runtime.snapshot("a")).toMatchObject({error:"连接暂不可用",answerDraft:draft,live:false,loading:false});
    expect(runtime.answer("a",q,draft)).toBe(true);
    expect(runtime.answer("a",q,draft)).toBe(false);
  });
  it.each(["approval", "answer"] as const)("resumes only the current turn's tools after %s, keeping its earlier results", async pause => {
    const previous = {toolCallId:"team-previous", name:"subagent_interaction_research",args:{},status:"success" as const};
    const read = {toolCallId:"read", name:"read_file",args:{},status:"success" as const};
    const pendingId = pause === "approval" ? approval.tool_call_id : "ask";
    const q:ConversationInput={question_id:"q",run_id:"turn",conversation_id:"a",tool_call_id:"ask",title:"文档名称？",kind:"text",
      options:[],allow_text:true,status:"pending",revision:1,answer:null,created_at:1,resolved_at:null};
    const loaded:Conversation = {...conversation(pause==="answer"?"waiting_input":"waiting_approval"),messages:[
      {id:"u1",role:"user",content:"旧任务",created_at:1},
      {id:"prev",role:"assistant",content:"旧答复",created_at:2,tool_calls:[previous]},
      {id:"u2",role:"user",content:"整理文档",created_at:3},
      {id:"r",role:"assistant",content:"",created_at:4,tool_calls:[read]},
      {id:"act",role:"assistant",content:"",created_at:5,tool_calls:JSON.stringify([{id:pendingId,function:{name:pause==="approval"?"bash":"ask_user",arguments:'{"title":"文档名称？"}'}}]) as unknown as never},
    ],execution_history:[
      {...previous,executionStatus:"succeeded",result:"旧复核意见",sequence:1},
      {...read,executionStatus:"succeeded",result:"正文",sequence:2},
    ]};
    const {runtime,pending,setInputs,emit,decide}=setup(loaded);
    if(pause==="approval")pending.mockResolvedValue([approval]);
    else setInputs([q]);
    await runtime.refresh("a");
    let release!:()=>void;
    let deciding:Promise<unknown>|undefined;
    if (pause==="approval"){
      decide.mockImplementationOnce(async (_id,_conv,cb)=>{
        cb({type:"approval_resolved",conversation_id:"a",approval_id:approval.approval_id,tool_call_id:approval.tool_call_id,status:"approved"});
        cb({type:"tool_end",conversation_id:"a",tool_call_id:approval.tool_call_id,status:"success",result:"本轮结果"});
        cb({type:"done",conversation_id:"a",message_id:"result",result:"整理文档"});
        await new Promise<void>(resolve=>{release=resolve});
      });
      deciding=runtime.decide(approval,"approve");
    }else{
      expect(runtime.answer("a",q,{revision:1,text:"报告"})).toBe(true);
      emit({type:"user_input_resolved",tool_call_id:"ask",args:{question_id:"q",run_id:"turn"}});
      emit({type:"tool_end",tool_call_id:"call",tool_name:"create_document",status:"success",result:"本轮结果"});
      emit({type:"done",message_id:"result",result:"整理文档"});
    }
    const messages=runtime.snapshot("a").messages;
    const result=messages.find(m=>m.id==="result");
    if(deciding){release();await deciding;}
    expect(result?.content).toBe("整理文档");
    expect(result?.process?.tools.map(call=>call.toolCallId)).toEqual(["read","call"]);
    expect(result?.process?.tools[0].result).toBe("正文");
    expect(messages.filter(m=>m.process?.tools.some(t=>t.toolCallId==="read"))).toHaveLength(1);
    expect(messages.find(m=>m.id==="prev")?.process?.tools[0].toolCallId).toBe("team-previous");
  });

  it("does not overwrite a newer turn with a delayed stop response", async()=>{
    const {runtime,stop,emit}=setup();
    runtime.send("a","先暂停这轮");
    let reject!:()=>void;
    stop.mockReturnValueOnce(new Promise(resolve=>{reject=()=>resolve({status:"error",error:"前一轮已结束"})}));
    const request=runtime.stop("a");
    emit({type:"done",message_id:"first",result:"前一轮完成"});
    expect(runtime.send("a","新的任务")).toBe(true);
    reject();await request;
    expect(runtime.snapshot("a").error).toBeNull();
    expect(runtime.snapshot("a").loading).toBe(true);
  });

  it("restores necessary input and submits the original question once without approval", async () => {
    const { runtime, setInputs, answerInput, decide } = setup(conversation("waiting_input"));
    const question: ConversationInput = { question_id: "question", run_id: "original-turn", conversation_id: "a", tool_call_id: "ask", title: "输出语言？", kind: "text", options: [], allow_text: true, status: "pending", revision: 1, answer: null, created_at: 1, resolved_at: null };
    setInputs([question]);
    await runtime.refresh("a");
    expect(runtime.snapshot("a").pendingInputs).toEqual([question]);
    expect(runtime.send("a", "another turn")).toBe(false);
    expect(runtime.answer("a", question, { revision: 1, text: "中文" })).toBe(true);
    expect(runtime.answer("a", question, { revision: 1, text: "中文" })).toBe(false);
    expect(answerInput).toHaveBeenCalledTimes(1);
    expect(decide).not.toHaveBeenCalled();
  });
  it("keeps the answer through a rejected request and only shows a receipt on acceptance", async () => {
    const { runtime, emit, setInputs, answerInput } = setup(conversation("waiting_input"));
    const question: ConversationInput = { question_id:"q", conversation_id:"a", run_id:"turn", tool_call_id:"ask",
      title:"哪种格式？", kind:"single_choice", options:[{id:"md",label:"文档",description:""}],
      allow_text:true, status:"pending", revision:1, answer:null, created_at:1, resolved_at:null };
    setInputs([question]);
    await runtime.refresh("a");
    const answer = { revision:1, option_id:"md", text:"简短一些" };
    expect(runtime.answer("a", question, {...answer,revision:2})).toBe(false);
    expect(answerInput).not.toHaveBeenCalled();
    expect(runtime.answer("a",question,answer)).toBe(true);
    emit({type:"error",error:"请求失败",request_rejected:true});
    emit({type:"stream_end"});
    await runtime.refresh("a");
    expect(runtime.snapshot("a").answerDraft).toEqual(answer);
    expect(runtime.snapshot("a").messages).toHaveLength(0);
    expect(runtime.answer("a",question,answer)).toBe(true);
    emit({type:"user_input_resolved",args:{question_id:"q",run_id:"turn"}});
    expect(runtime.snapshot("a").messages[0]?.reply).toEqual({title:"哪种格式？",answer:"文档\n简短一些"});
    expect(runtime.snapshot("a").answerDraft).toBeUndefined();
    expect(runtime.snapshot("a").pendingInputs).toHaveLength(0);
    emit({type:"user_input_required",args:{...question,question_id:"next"}});
    expect(runtime.snapshot("a").pendingInputs[0].question_id).toBe("next");
    expect(runtime.snapshot("a").answerDraft).toBeUndefined();
  });
  it("keeps actual provider reasoning and called tools on completion and after reloading protocol history", async () => {
    const { runtime, emit, load } = setup();
    runtime.send("a", "read file");
    emit({ type: "reasoning", token: "provider thought" });
    emit({ type: "tool_start", tool_call_id: "real-call", tool_name: "read_file", args: { path: "a.txt" } });
    emit({ type: "tool_end", tool_call_id: "real-call", tool_name: "read_file", status: "success", result: "actual file" });
    emit({ type: "token", token: "answer" });
    emit({ type: "done", message_id: "answer" });
    const live = runtime.snapshot("a").messages;
    expect(live[live.length - 1].process?.reasoning).toBe("provider thought");
    expect(live[live.length - 1].process?.tools[0].execution?.status).toBe("success");
    load.mockResolvedValue({ ...conversation("completed"), messages: [{ id: "u", role: "user", content: "read file", created_at: 1 }, { id: "saved", role: "assistant", content: "answer", created_at: 2 }], turn_reasoning: { u: "provider thought" } });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").messages[1].process?.reasoning).toBe("provider thought");
    expect(runtime.snapshot("a").live).toBe(false);
  });
  it("takes automatic workspace changes only from real backend mode events", async () => {
    const { runtime, emit, load } = setup();
    runtime.send("a", "请帮我处理项目");
    expect(runtime.snapshot("a").workspaceMode).toBe("auto");
    emit({ type: "workspace_mode", mode: "work", reason: "需要操作工作区", automatic: true });
    expect(runtime.snapshot("a").workspaceMode).toBe("work");
    expect(runtime.snapshot("a").modeNotice?.automatic).toBe(true);
    load.mockResolvedValue({ ...conversation("completed"), workspace_mode: "work" });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").workspaceMode).toBe("work");
  });

  it("shows an applied supplement in the current turn and clears provisional text", () => {
    const { runtime, emit, send } = setup();
    runtime.send("a", "写入交付");
    emit({ type: "connected", turn_id: "turn-1", accepts_steering: true, user_message_id: "original" });
    emit({ type: "token", token: "原方案" });
    emit({ type: "steering_applied", message_id: "supplement-1", result: "改为只讨论" });
    expect(runtime.snapshot("a").steeringTurnId).toBe("turn-1");
    expect(runtime.snapshot("a").run.content).toBe("");
    expect(runtime.snapshot("a").messages.slice(-1)[0]).toMatchObject({ id: "supplement-1", role: "user", content: "改为只讨论" });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("persists manual selection and restores the backend workspace mode on a fresh load", async () => {
    const { runtime, setMode } = setup({ ...conversation("idle"), workspace_mode: "create" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").workspaceMode).toBe("create");
    await runtime.changeWorkspaceMode("a", "work");
    expect(setMode).toHaveBeenCalledWith("a", "work");
    expect(runtime.snapshot("a").workspaceMode).toBe("work");
  });
  it("retains the real mode when manual persistence fails", async () => {
    const { runtime, setMode } = setup({ ...conversation("idle"), workspace_mode: "work" });
    await runtime.refresh("a");
    setMode.mockRejectedValue(new Error("mode could not be saved"));
    await expect(runtime.changeWorkspaceMode("a", "create")).rejects.toThrow("could not be saved");
    expect(runtime.snapshot("a").workspaceMode).toBe("work");
    expect(runtime.snapshot("a").modeError).toBe("mode could not be saved");
    expect(runtime.snapshot("a").modeChanging).toBe(false);
  });
  it("keeps a draft mode local and dispatches it explicitly when a real conversation is created", async () => {
    const { runtime, setMode, send } = setup();
    await runtime.changeWorkspaceMode("__draft__", "create");
    expect(setMode).not.toHaveBeenCalled();
    runtime.send("a", "creative task", null, { workspace_mode: runtime.snapshot("__draft__").workspaceMode });
    expect(send).toHaveBeenCalledWith("creative task", "a", expect.any(Function), null, { workspace_mode: "create" });
  });

  it("reconciles an approval conflict and continues observing the actual running task", async () => {
    const { runtime, pending, load, decide } = setup(conversation("waiting_approval"));
    pending.mockResolvedValue([approval]);
    await runtime.refresh("a");
    pending.mockResolvedValue([]);
    load.mockResolvedValue(conversation("running"));
    decide.mockRejectedValue(new Error("HTTP 409 already consumed"));
    await expect(runtime.decide(approval, "approve")).rejects.toThrow("409");
    expect(runtime.snapshot("a").pendingApprovals).toEqual([]);
    expect(runtime.snapshot("a").loading).toBe(true);
    load.mockResolvedValue({ ...conversation("completed"), messages: [{ id: "actual", role: "assistant", content: "finished elsewhere", created_at: 3 }] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(runtime.snapshot("a").messages[0].content).toBe("finished elsewhere");
  });

  it("clears a disconnected accepted stream error when its backend run completes", async () => {
    const { runtime, emit, load } = setup(conversation("running"));
    runtime.send("a", "continue");
    emit({ type: "connected" });
    emit({ type: "token", token: "partial" });
    emit({ type: "error", error: "network lost" });
    load.mockResolvedValue({ ...conversation("completed"), messages: [{ id: "answer", role: "assistant", content: "complete answer", created_at: 3 }] });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").error).toBeNull();
    expect(runtime.snapshot("a").finished).toBe(true);
    expect(runtime.snapshot("a").messages[0].content).toBe("complete answer");
  });

  it("uses a new backend run timestamp to recover acceptance before any token arrived", async () => {
    const { runtime, emit, load } = setup(conversation("idle"));
    runtime.send("a", "continue");
    emit({ type: "error", error: "connection dropped before connected frame" });
    load.mockResolvedValue({ ...conversation("completed"), run_started_at: Date.now() + 1 });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").error).toBeNull();
    expect(runtime.snapshot("a").finished).toBe(true);
  });

  it("keeps HTTP admission rejection separate from a different completed backend run", async () => {
    const { runtime, emit, load } = setup(conversation("idle"));
    runtime.send("a", "rejected turn");
    emit({ type: "error", error: "HTTP 409 rejected", request_rejected: true });
    load.mockResolvedValue({ ...conversation("completed"), run_started_at: Date.now() + 1 });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").error).toBe("HTTP 409 rejected");
    expect(runtime.snapshot("a").finished).toBe(false);
  });

  it("polls a recovered background run until the backend persists its answer", async () => {
    const { runtime, load } = setup(conversation("running"));
    await runtime.refresh("a");
    load.mockResolvedValue({ ...conversation("completed"), messages: [{ id: "saved-answer", role: "assistant", content: "persisted answer", created_at: 3 }] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(runtime.snapshot("a").messages[0].content).toBe("persisted answer");
    expect(runtime.snapshot("a").loading).toBe(false);
    expect(runtime.snapshot("a").run.terminal).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("keeps a rejected request visible when the persisted conversation has no new run", async () => {
    const { runtime, emit } = setup(conversation("idle"));
    runtime.send("a", "cannot run");
    emit({ type: "error", error: "selected model unavailable" });
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").error).toBe("selected model unavailable");
    expect(runtime.snapshot("a").finished).toBe(false);
  });
  it("keeps other conversations isolated when an unobserved conversation completes", () => {
    const { runtime, emit } = setup();
    runtime.send("a", "hello");
    const unsubscribe = runtime.subscribe("b", () => undefined);
    emit({ type: "token", token: "answer for a" });
    emit({ type: "done", message_id: "answer-a" });
    expect(runtime.snapshot("b").messages).toEqual([]);
    expect(runtime.snapshot("b").run.content).toBe("");
    const messages = runtime.snapshot("a").messages;
    expect(messages[messages.length - 1].content).toBe("answer for a");
    unsubscribe();
  });

  it("does not claim EOF completed a task whose backend is still running", async () => {
    const { runtime, emit } = setup(conversation("running"));
    runtime.send("a", "continue");
    emit({ type: "stream_end" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").loading).toBe(true);
    expect(runtime.snapshot("a").run.terminal).toBe(false);
    expect(runtime.snapshot("a").finished).toBe(false);
  });
  it("reconciles stale pending history with the actual resolved approval", async () => {
    const persisted = { ...conversation("completed"), execution_history: [{ toolCallId: "call", approvalId: "approval", name: "bash", args: {}, approvalStatus: "pending", executionStatus: "awaiting_approval", sequence: 1 }] };
    const { runtime, lookup } = setup(persisted);
    lookup.mockResolvedValue({ ...approval, status: "rejected" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").run.records.call.approvalStatus).toBe("rejected");
    expect(runtime.snapshot("a").run.records.call.executionStatus).toBe("rejected");
    expect(runtime.snapshot("a").pendingApprovals).toEqual([]);
  });
  it("keeps consuming tokens and completion while the page has no subscribers", async () => {
    const { runtime, emit } = setup();
    const unsubscribe = runtime.subscribe("a", () => undefined);
    runtime.send("a", "hello");
    emit({ type: "token", token: "first " });
    unsubscribe();
    emit({ type: "token", token: "second" });
    emit({ type: "done", message_id: "answer" });
    const snapshot = runtime.snapshot("a");
    expect(snapshot.messages[snapshot.messages.length - 1]?.content).toBe("first second");
    expect(snapshot.loading).toBe(false);
    expect(snapshot.run.terminal).toBe(true);
  });

  it("recovers a pending approval as current actionable execution after a fresh page load", async () => {
    const { runtime, pending, decide, emit } = setup(conversation("waiting_approval"));
    pending.mockResolvedValue([approval]);
    await runtime.refresh("a");
    expect(runtime.snapshot("a").run.records.call.approvalId).toBe("approval");
    expect(runtime.snapshot("a").run.records.call.executionStatus).toBe("awaiting_approval");
    const decision = runtime.decide(approval, "approve");
    expect(decide).toHaveBeenCalledWith("approval", "a", expect.any(Function));
    emit({ type: "approval_resolved", approval_id: "approval", tool_call_id: "call", status: "approved" });
    emit({ type: "token", token: "continued" });
    emit({ type: "done", message_id: "continued-answer" });
    const messages = runtime.snapshot("a").messages;
    expect(messages[messages.length - 1]?.content).toBe("continued");
    await decision;
  });

  it("recovers genuine running and failed backend state without manufacturing completion", async () => {
    const { runtime, load } = setup(conversation("running"));
    await runtime.refresh("a");
    expect(runtime.snapshot("a").loading).toBe(true);
    expect(runtime.snapshot("a").run.terminal).toBe(false);
    load.mockResolvedValue({ ...conversation("failed"), run_error: "provider rejected" });
    await runtime.refresh("a");
    expect(runtime.snapshot("a").loading).toBe(false);
    expect(runtime.snapshot("a").error).toBe("provider rejected");
    expect(runtime.snapshot("a").messages).toEqual([]);
  });

  it("does not let hydration replace a newer live run", async () => {
    const { runtime, load, emit } = setup();
    let resolve!: (value: Conversation) => void;
    load.mockReturnValue(new Promise((done) => { resolve = done; }));
    const refreshing = runtime.refresh("a");
    runtime.send("a", "new turn");
    emit({ type: "token", token: "new answer" });
    resolve(conversation("idle"));
    await refreshing;
    expect(runtime.snapshot("a").run.content).toBe("new answer");
    expect(runtime.snapshot("a").messages[0].content).toBe("new turn");
  });
});
