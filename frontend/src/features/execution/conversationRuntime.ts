import type { AgentEvent, ConversationInput, UserInputAnswer } from "../../api/chat";
import type { MessageMutationResult, MessageRollbackResult } from "../../api/conversations";
import { MessageMutationError } from "../../api/conversations";
import type { AttachmentReference, Conversation, Message, WorkspaceMode } from "../../types";
import type { PendingApproval } from "../../types/approval";
import type { ChatRequestOptions } from "../../components/chat/chatRequestOptions";
import { createInitialAgentRunState, createInitialAgentWorkspaceState, reduceAgentEvent, reduceExecutionWorkspace, selectActiveRun, toToolCallRecords } from "./reducer";
import { createDecisionGate } from "./decisionGate";
import { reconcilePersistedApproval } from "./approvalReconciliation";
import type { AgentRunState } from "./model";
import type { AnswerSession } from "./answerSession";
import { projectConversationMessages, questionReply, teamAnswer } from "./conversationProcess";

export type ConversationActivity = "idle" | "thinking" | "speaking" | "waiting" | "succeeded" | "failed";

const activityByEvent = new Map<string, ConversationActivity>([
  ["token", "speaking"],
  ["tool_start", "thinking"],
  ["approval_required", "waiting"],
  ["user_input_required", "waiting"],
  ["done", "succeeded"],
  ["error", "failed"],
]);

interface RuntimeDependencies {
  loadConversation: (id: string) => Promise<Conversation>;
  rollbackMessage: (conversationId: string, messageId: string) => Promise<MessageRollbackResult>;
  deleteMessage: (conversationId: string, messageId: string) => Promise<MessageMutationResult>;
  listConversationInputs: (id: string) => Promise<ConversationInput[]>;
  answerConversationInput: (id: string, answer: UserInputAnswer, onEvent: (event: AgentEvent) => void, conversationId: string) => AbortController;
  listPendingApprovals: () => Promise<PendingApproval[] | null>;
  getApproval: (id: string) => Promise<PendingApproval | null>;
  sendMessage: (text: string, id: string | null, onEvent: (event: AgentEvent) => void, workflowId?: string | null, options?: ChatRequestOptions) => AbortController;
  approveAction: (id: string, conversationId: string | null, onEvent: (event: AgentEvent) => void) => Promise<void>;
  rejectAction: (id: string, conversationId: string | null, onEvent: (event: AgentEvent) => void) => Promise<void>;
  stopGeneration: (id: string) => Promise<unknown>;
  setWorkspaceMode: (id: string, mode: WorkspaceMode) => Promise<{ mode: WorkspaceMode }>;
  onApprovals?: (id: string, approvals: PendingApproval[]) => void;
  onQuestionChange?: () => void;
  answerSession?: () => Promise<AnswerSession|undefined>;
}
export interface SubmittedTurn {
  text: string;
  workflowId?: string | null;
  options?: ChatRequestOptions;
  attachments: AttachmentReference[];
}
export interface ConversationRuntimeSnapshot {
  messages: Message[];
  run: AgentRunState;
  loading: boolean;
  error: string | null;
  finished: boolean;
  lastSubmittedText: string;
  lastSubmission: SubmittedTurn | null;
  retryMessageId: string | null;
  historyMutation: string | null;
  affectedUserMessageId: string | null;
  modelRoute: AgentEvent | null;
  recoveryNotice?: string;
  conversation: Conversation | null;
  pendingApprovals: PendingApproval[];
  pendingInputs: ConversationInput[];
  answerDraft?: UserInputAnswer;
  resolving: Record<string, boolean>;
  workspaceMode: WorkspaceMode;
  modeChanging: boolean;
  modeError: string | null;
  modeNotice: { mode: WorkspaceMode; reason: string; automatic: boolean } | null;
  interaction: import("../../api/chat").TurnTools | null;
  steeringTurnId: string | null;
  live: boolean;
}
interface RuntimeEntry {
  snapshot: ConversationRuntimeSnapshot;
  drafts?: AnswerSession;
  retiredQuestion?: string;
  listeners: Set<() => void>;
  revision: number;
  refreshVersion: number;
  streaming: boolean;
  streamError: string | null;
  submittedAt: number | null;
  previousRunStartedAt: number | null;
  accepted: boolean;
  requestRejected: boolean;
  optimisticMessageId: string | null;
  poll: ReturnType<typeof setTimeout> | null;
}

function sameQuestion(a?:ConversationInput,b?:ConversationInput) {
  return a?.conversation_id===b?.conversation_id && a?.question_id===b?.question_id && a?.revision===b?.revision && a?.run_id===b?.run_id && a?.tool_call_id===b?.tool_call_id;
}

// A restored execution sidebar contains the whole conversation. A continuation
// must retain the current question's earlier tools without replaying older ones.
function resumeTurn(snapshot: ConversationRuntimeSnapshot): AgentRunState {
  const { messages, run, pendingApprovals } = snapshot;
  const owner = [...messages].reverse().find(message => message.role === "user");
  const turn = messages.slice(owner ? messages.indexOf(owner) + 1 : 0);
  const current = new Set(turn.flatMap(message => message.process?.tools.map(tool => tool.toolCallId) ?? []));
  for (const approval of pendingApprovals) current.add(approval.tool_call_id);
  const persisted = new Set(snapshot.conversation?.execution_history?.map(record => record.toolCallId));
  const order = run.order.filter(id => run.records[id].name !== "ask_user" && (current.has(id) || !persisted.has(id)));
  return {
    ...createInitialAgentRunState(run.conversationId), connection:"connecting",
    order, records: Object.fromEntries(order.map(id => [id,run.records[id]])),
    nextSequence: run.nextSequence,
    reasoning: run.reasoning || turn.find(message => message.process?.reasoning)?.process?.reasoning || "",
  };
}

/** Conversation transports and execution outlive every page that observes them. */
export function createConversationRuntime(dependencies: RuntimeDependencies) {
  const activityListeners = new Set<(activity: ConversationActivity) => void>();
  let activityConversation: string | null = null;
  let activity: ConversationActivity = "idle";

  function publishActivity(next: ConversationActivity) {
    if (activity === next) return;
    activity = next;
    activityListeners.forEach(listener => listener(next));
  }

  const entries = new Map<string, RuntimeEntry>();
  function entry(id: string): RuntimeEntry {
    let value = entries.get(id);
    if (!value) {
      value = {
        snapshot: { messages: [], run: createInitialAgentRunState(id), loading: false, error: null,
          finished: false, lastSubmittedText: "", lastSubmission: null, retryMessageId: null, historyMutation: null, affectedUserMessageId: null, modelRoute: null, recoveryNotice: undefined, conversation: null, pendingApprovals: [], pendingInputs: [], resolving: {},
          workspaceMode: "auto", modeChanging: false, modeError: null, modeNotice: null, interaction: null, steeringTurnId: null, live: false },
        listeners: new Set(), revision: 0, refreshVersion: 0, streaming: false, streamError: null,
        submittedAt: null, previousRunStartedAt: null, accepted: false, requestRejected: false, optimisticMessageId: null, poll: null,
      };
      entries.set(id, value);
    }
    return value;
  }
  function publish(id: string, patch: Partial<ConversationRuntimeSnapshot>) {
    const value = entry(id);
    const previous = value.snapshot.pendingInputs[0];
    const next = patch.pendingInputs?.[0];
    const changed = patch.pendingInputs !== undefined && !sameQuestion(previous,next);
    if (changed) {
      if (previous) value.drafts?.save(previous, undefined);
      patch.answerDraft = undefined;
      if(next && dependencies.answerSession) {
        void dependencies.answerSession().then(drafts => {
          if (!drafts || !sameQuestion(value.snapshot.pendingInputs[0],next)) return;
          value.drafts=drafts;
          // This request can finish after the user has already started typing.
          if(value.snapshot.answerDraft)drafts.save(next,value.snapshot.answerDraft);
          else {
            const restored=drafts.read(next);
            if(restored)publish(id,{answerDraft:restored});
          }
        }).catch(()=>undefined);
      }
    } else if (previous && patch.answerDraft) value.drafts?.save(previous,patch.answerDraft);
    value.snapshot = { ...value.snapshot, ...patch };
    if (changed) dependencies.onQuestionChange?.();
    if (patch.pendingApprovals) dependencies.onApprovals?.(id, patch.pendingApprovals);
    value.listeners.forEach((listener) => listener());
  }
  function schedule(id: string) {
    const value = entry(id);
    if (value.poll) clearTimeout(value.poll);
    value.poll = null;
    const status = value.snapshot.conversation?.run_status;
    if (!value.streaming && !value.snapshot.historyMutation && (status === "running" || status === "waiting_approval" || status === "waiting_input")) {
      value.poll = setTimeout(() => { value.poll = null; void refresh(id); }, 1500);
    }
  }
  async function refresh(id: string, duringMutation = false) {
    const value = entry(id);
    if (value.streaming || value.snapshot.historyMutation && !duringMutation) return;
    const revision = value.revision;
    const version = ++value.refreshVersion;
    try {
      const [conversation, approvals, inputs] = await Promise.all([
        dependencies.loadConversation(id), dependencies.listPendingApprovals(), dependencies.listConversationInputs(id),
      ]);
      if (value.streaming || revision !== value.revision || version !== value.refreshVersion) return;
      const workspace = reduceExecutionWorkspace(createInitialAgentWorkspaceState(id), {
        type: "hydrate_history", conversationId: id,
        toolCalls: conversation.messages.flatMap((message) => message.tool_calls || []),
        executionHistory: conversation.execution_history,
      });
      let run = selectActiveRun(workspace);
      const pendingApprovals = approvals === null ? [...value.snapshot.pendingApprovals] : approvals.filter((approval) => approval.conversation_id === id);
      const recordsToReconcile = run.order.map((recordId) => run.records[recordId]).filter((record) =>
        record.approvalStatus === "pending" && record.approvalId && !pendingApprovals.some((approval) => approval.approval_id === record.approvalId));
      const resolved = await Promise.all(recordsToReconcile.map(async (record) => ({ record, approval: await dependencies.getApproval(record.approvalId!) })));
      if (value.streaming || revision !== value.revision || version !== value.refreshVersion) return;
      for (const { record, approval } of resolved) {
        const reconciliation = reconcilePersistedApproval(record, approval);
        if (reconciliation.kind === "pending") pendingApprovals.push(reconciliation.approval);
        if (reconciliation.kind === "resolved") run = reduceAgentEvent(run, reconciliation.event);
      }
      // Pending approvals are authoritative even if the history write is still in flight.
      for (const approval of pendingApprovals) {
        run = reduceAgentEvent(run, { type: "approval_required", conversation_id: id,
          tool_call_id: approval.tool_call_id, tool_name: approval.tool_name, args: approval.arguments,
          approval_id: approval.approval_id, risk_level: approval.risk_level, reason: approval.reason });
      }
      const status = conversation.run_status;
      const pendingInputs = inputs.filter(question=>question.conversation_id===id && question.status==="pending" && question.question_id!==value.retiredQuestion);
      if (value.snapshot.pendingInputs.length && !pendingInputs.length && !value.streaming) {
        // A different window may have answered while this request was in flight.
        value.streamError = null;
      }
      const failed = status === "failed" || status === "interrupted";
      const terminal = status === "completed" || failed || status === "cancelled";
      const persistedCurrentRun = value.submittedAt !== null && conversation.run_started_at != null
        && conversation.run_started_at >= value.submittedAt && conversation.run_started_at !== value.previousRunStartedAt;
      const latestUser = [...conversation.messages].reverse().find((message) => message.role === "user");
      // A different window can start a new request without sending this runtime its route event.
      const sameRequest = value.snapshot.interaction && latestUser
        && latestUser.id === [...value.snapshot.messages].reverse().find(message => message.role === "user")?.id;
      const retryMessageId = failed && !value.requestRejected && (value.submittedAt === null || value.accepted || persistedCurrentRun)
        ? latestUser?.id ?? null : null;
      if (status === "completed" && !value.requestRejected && (value.accepted || persistedCurrentRun)) value.streamError = null;
      run = { ...run, connection: failed ? "error" : status === "idle" ? "idle" : "connected",
        terminal, terminalError: failed ? conversation.run_error || "执行已中断" : null };
      const pendingSubmission = value.submittedAt !== null && (value.requestRejected || (!value.accepted && !persistedCurrentRun));
      const completedCurrentRun = status === "completed" && !value.requestRejected && (value.accepted || persistedCurrentRun);
      const lastSubmission = completedCurrentRun ? null : pendingSubmission ? value.snapshot.lastSubmission : failed && latestUser && !value.snapshot.lastSubmission
        ? { text: latestUser.content, attachments: latestUser.attachments ?? [] } : value.snapshot.lastSubmission;
      publish(id, { conversation, run, messages: projectConversationMessages(conversation), live: false,
        interaction: sameRequest ? value.snapshot.interaction : null,
        workspaceMode: conversation.workspace_mode ?? value.snapshot.workspaceMode,
        loading: status === "running", error: value.streamError || run.terminalError, pendingApprovals, pendingInputs, retryMessageId,
        lastSubmittedText: pendingSubmission ? value.snapshot.lastSubmittedText : latestUser?.content ?? value.snapshot.lastSubmittedText,
        lastSubmission,
        finished: status === "completed" && !value.streamError, resolving: {} });
      if (activityConversation === id) {
        if (pendingApprovals.length || pendingInputs.length || status === "waiting_approval" || status === "waiting_input") {
          publishActivity("waiting");
        } else if (status === "running") {
          publishActivity("thinking");
        } else {
          activityConversation = null;
          publishActivity(completedCurrentRun ? "succeeded" : failed && (value.accepted || persistedCurrentRun) ? "failed" : "idle");
        }
      }
    } catch (error) {
      if (revision === value.revision && version === value.refreshVersion) {
        publish(id, { error: error instanceof Error ? error.message : "读取执行状态失败" });
      }
    }
    schedule(id);
  }
  function event(id: string, incoming: AgentEvent) {
    if (incoming.conversation_id && incoming.conversation_id !== id) return;
    const value = entry(id);
    const previous = value.snapshot;
    if (["connected", "token", "reply_checkpoint", "reasoning", "reasoning_snapshot", "tool_start", "tool_end", "approval_required", "approval_resolved", "user_input_required", "user_input_resolved", "done"].includes(incoming.type)) value.accepted = true;
    if (incoming.request_rejected) value.requestRejected = true;
    const run = reduceAgentEvent(previous.run, incoming);
    const patch: Partial<ConversationRuntimeSnapshot> = { run };
    if (incoming.type === "recovery_scheduled") {
      const { attempt, delay_seconds: seconds } = incoming.args ?? {};
      if (typeof attempt === "number" && typeof seconds === "number") {
        patch.recoveryNotice = `已保存进度，等待 ${seconds} 秒后自动续办（第 ${attempt} 次）`;
      }
    } else if (incoming.type === "recovery_resuming") {
      patch.recoveryNotice = "正在从已保存的步骤继续执行…";
    } else if (previous.recoveryNotice && ["done","error","tool_start","token","approval_required","user_input_required"].includes(incoming.type)) {
      patch.recoveryNotice = undefined;
    }
    if (incoming.type === "connected" && incoming.user_message_id && value.optimisticMessageId) {
      patch.messages = previous.messages.map((message) => message.id === value.optimisticMessageId ? { ...message, id: incoming.user_message_id! } : message);
      value.optimisticMessageId = null;
    }
    if (incoming.type === "connected" && incoming.accepts_steering) patch.steeringTurnId = incoming.turn_id ?? null;
    if (incoming.type === "steering_applied" && incoming.message_id && incoming.result) {
      patch.messages = previous.messages.some(message => message.id === incoming.message_id) ? previous.messages : [
        ...previous.messages, { id: incoming.message_id, role: "user", content: incoming.result, created_at: Date.now() },
      ];
    }
    if (incoming.type === "tool_end" && incoming.tool_name==="schedule_todo" && incoming.status==="success" && typeof window!=="undefined") {
      window.dispatchEvent(new Event("yilian:plan-changed"));
      if(window.__TAURI_INTERNALS__){
        const plan=new BroadcastChannel("yilian:plan-updates");
        plan.postMessage("changed");
        plan.close();
      }
    }
    if (incoming.type === "workspace_mode" && incoming.mode) {
      patch.workspaceMode = incoming.mode;
      patch.modeNotice = { mode: incoming.mode, reason: incoming.reason || "", automatic: incoming.automatic === true };
    }
    if (incoming.type === "interaction_route") {
      const {agent_id,exchange,scope,available_tools,unavailable_tool_reasons,role_label,workflow_id,workflow_label,workflow_source,skill_rule,reasons}=incoming;
      if(reasons?.includes("steering_read_only") && previous.interaction){
        const excluded={...previous.interaction.unavailable_tool_reasons};
        for(const name of previous.interaction.available_tools??[]){
          if(!available_tools?.includes(name))excluded[name]="你已补充只读要求，本轮不再提供此工具。";
        }
        patch.interaction={...previous.interaction,scope,available_tools,reasons,unavailable_tool_reasons:excluded};
      }else{
        patch.interaction = {agent_id,exchange,scope,available_tools,unavailable_tool_reasons,role_label,workflow_id,workflow_label,workflow_source,skill_rule,reasons};
      }
    }
    if (incoming.type === "approval_required" && incoming.approval_id) {
      const risk = incoming.risk_level;
      const approval: PendingApproval = { approval_id: incoming.approval_id, conversation_id: id,
        tool_call_id: incoming.tool_call_id || "", tool_name: incoming.tool_name || "", arguments: incoming.args || {},
        risk_level: risk === "low" || risk === "medium" || risk === "high" || risk === "critical" ? risk : "unknown",
        reason: incoming.reason || "", status: "pending", created_at: new Date().toISOString(), expires_at: "" };
      patch.pendingApprovals = [...previous.pendingApprovals.filter((item) => item.approval_id !== approval.approval_id), approval];
    }
    if (incoming.type === "user_input_required" && incoming.args) {
      const question = incoming.args as unknown as ConversationInput;
      if (question.conversation_id !== id || question.status !== "pending" || question.question_id===value.retiredQuestion) return;
      patch.pendingInputs = [question]; patch.loading = false; patch.resolving = {};
    }
    if (incoming.type === "user_input_resolved") {
      const question = previous.pendingInputs[0];
      if (!question || question.question_id !== incoming.args?.question_id ||
          (incoming.args?.run_id && incoming.args.run_id !== question.run_id) ||
          (incoming.tool_call_id && incoming.tool_call_id !== question.tool_call_id)) return;
      value.retiredQuestion=question.question_id;
      if (previous.answerDraft && previous.resolving[question.question_id]) {
        patch.messages = [...previous.messages, {
          id: "reply:" + question.question_id, role: "tool", content: "", created_at: Date.now(),
          tool_call_id: question.tool_call_id, tool_name: "ask_user",
          reply: questionReply(question, previous.answerDraft),
        }];
      }
      patch.pendingInputs = [];
      patch.resolving = {};
      patch.loading = true;
    }
    if (incoming.type === "approval_resolved") {
      patch.pendingApprovals = previous.pendingApprovals.filter((approval) => approval.approval_id !== incoming.approval_id);
    }
    if (incoming.type === "model_route") {
      const before = previous.modelRoute?.interrupted_content;
      const next = incoming.interrupted_content;
      patch.modelRoute = { ...incoming, interrupted_content: before && next && before !== next ? `${before}\n\n────────\n\n${next}` : next || before };
    }
    if (incoming.type === "done") {
      const tools = toToolCallRecords(run).map(record => ({ ...record, execution: record }));
      const message: Message = { id: incoming.message_id || crypto.randomUUID(), role: "assistant", content: teamAnswer(run.content, tools, false, [...previous.messages].reverse().find(item => item.role === "user")?.content),
        created_at: Date.now(), process: { reasoning: run.reasoning || undefined, tools } };
      if (!previous.messages.some(item => item.id === message.id)) {
        // A paused turn can already have an empty, process-only placeholder.
        // Move its receipts to the completed reply, leaving earlier turns alone.
        const owner = [...previous.messages].reverse().find(item => item.role === "user");
        const boundary = owner ? previous.messages.indexOf(owner) : -1;
        const messages = previous.messages.flatMap((item,index) => {
          if (index <= boundary || item.role !== "assistant" || !item.process) return [item];
          if (!item.process.tools.every(call => run.records[call.toolCallId])) return [item];
          return item.content ? [{ ...item, process: undefined }] : [];
        });
        patch.messages = [...messages,message];
      }
      patch.loading = false;
      patch.finished = true;
    }
    if (incoming.type === "error") { value.streamError = incoming.error || "生成失败"; patch.loading = false; patch.error = value.streamError; patch.finished = false; patch.affectedUserMessageId = incoming.affected_user_message_id ?? null; }
    if (incoming.type === "stream_end") {
      value.streaming = false;
      patch.resolving = {};
      patch.live = false;
      patch.steeringTurnId = null;
      // EOF is not a backend terminal state. Read the persisted run state.
      if (previous.pendingApprovals.length > 0 || previous.pendingInputs.length > 0) patch.loading = false;
    }
    publish(id, patch);
    if (id === activityConversation) {
      const nextActivity = activityByEvent.get(incoming.type);
      if (nextActivity) {
        if (nextActivity === "succeeded" || nextActivity === "failed") activityConversation = null;
        publishActivity(nextActivity);
      }
    }
    if (incoming.type === "stream_end") void refresh(id);
  }
  function start(id: string) {
    const value = entry(id);
    value.revision++;
    value.streaming = true;
    value.streamError = null;
    value.submittedAt = Date.now();
    value.previousRunStartedAt = value.snapshot.conversation?.run_started_at ?? null;
    value.accepted = false;
    value.requestRejected = false;
    value.optimisticMessageId = null;
    if (value.poll) clearTimeout(value.poll);
    value.poll = null;
    publish(id, { loading: true, error: null, finished: false, live: true, retryMessageId: null, affectedUserMessageId: null, steeringTurnId: null });
    activityConversation = id;
    publishActivity("thinking");
    return value.revision;
  }
  async function changeHistory<T extends MessageMutationResult>(id: string, messageId: string, operation: () => Promise<T>): Promise<T> {
    const value = entry(id);
    if (value.streaming || value.snapshot.loading) throw new Error("请先停止当前执行");
    if (value.snapshot.historyMutation) throw new Error("正在处理消息");
    if (!value.snapshot.conversation?.messages.some((message) => message.id === messageId)) throw new Error("消息尚未同步，请刷新后重试");
    value.refreshVersion++;
    if (value.poll) clearTimeout(value.poll);
    value.poll = null;
    publish(id, { historyMutation: messageId, error: null, affectedUserMessageId: null });
    try {
      const result = await operation();
      const conversation = result.conversation;
      value.revision++;
      value.refreshVersion++;
      value.streaming = false;
      value.streamError = null;
      value.submittedAt = null;
      value.previousRunStartedAt = conversation.run_started_at ?? null;
      value.accepted = false;
      value.requestRejected = false;
      const workspace = reduceExecutionWorkspace(createInitialAgentWorkspaceState(id), {
        type: "hydrate_history", conversationId: id,
        toolCalls: conversation.messages.flatMap((message) => message.tool_calls || []),
        executionHistory: conversation.execution_history,
      });
      const run = selectActiveRun(workspace);
      const approvalIds = new Set(run.order.map((recordId) => run.records[recordId].approvalId));
      publish(id, {
        conversation, run, messages: projectConversationMessages(conversation),
        loading: false, live: false, finished: false, modelRoute: null, recoveryNotice: undefined, interaction: null, retryMessageId: null, resolving: {},
        pendingApprovals: value.snapshot.pendingApprovals.filter((approval) => approvalIds.has(approval.approval_id)),
        pendingInputs: conversation.run_status === "waiting_input" ? value.snapshot.pendingInputs : [],
        lastSubmittedText: [...conversation.messages].reverse().find((message) => message.role === "user")?.content ?? "",
        lastSubmission: null,
        workspaceMode: conversation.workspace_mode ?? value.snapshot.workspaceMode,
      });
      await refresh(id, true);
      return result;
    } catch (error) {
      publish(id, { error: error instanceof Error ? error.message : "消息操作失败", affectedUserMessageId: error instanceof MessageMutationError ? error.affectedUserMessageId ?? null : null });
      throw error;
    } finally {
      publish(id, { historyMutation: null });
      schedule(id);
    }
  }
  const decisions = createDecisionGate(async (approvalId, decision) => {
    const match = [...entries.entries()].find(([, value]) => value.snapshot.pendingApprovals.some((approval) => approval.approval_id === approvalId));
    if (!match) throw new Error("审批已不在待确认列表，请刷新执行状态");
    const [id, value] = match;
    if (value.snapshot.historyMutation) throw new Error("正在处理消息");
    const revision = start(id);
    publish(id, { run: resumeTurn(value.snapshot), resolving: { ...value.snapshot.resolving, [approvalId]: true } });
    try {
      const submit = decision === "approve" ? dependencies.approveAction : dependencies.rejectAction;
      await submit(approvalId, id, (incoming) => { if (revision === value.revision) event(id, incoming); });
      if (revision === value.revision) event(id, { type: "stream_end", conversation_id: id });
    } catch (error) {
      if (revision !== value.revision) throw error;
      value.streaming = false;
      publish(id, { loading: false, resolving: {}, error: error instanceof Error ? error.message : "审批请求失败" });
      if (activityConversation === id && revision === value.revision) {
        activityConversation = null;
        publishActivity("failed");
      }
      // Another client may already have consumed this approval and resumed the task.
      // Reconcile its actual status and restore observation before returning the error.
      await refresh(id);
      throw error;
    }
  });
  return {
    snapshot: (id: string) => entry(id).snapshot,
    subscribe: (id: string, listener: () => void) => { entry(id).listeners.add(listener); return () => { entry(id).listeners.delete(listener); }; },
    subscribeActivity(listener: (next: ConversationActivity) => void) {
      activityListeners.add(listener);
      return () => { activityListeners.delete(listener); };
    },
    currentActivity: () => activity,
    refresh,
    rollback(id: string, messageId: string) { return changeHistory(id, messageId, () => dependencies.rollbackMessage(id, messageId)); },
    deleteMessage(id: string, messageId: string) { return changeHistory(id, messageId, () => dependencies.deleteMessage(id, messageId)); },
    async changeWorkspaceMode(id: string, mode: WorkspaceMode) {
      const value = entry(id);
      publish(id, { modeChanging: true, modeError: null });
      try {
        const result = id === "__draft__" ? { mode } : await dependencies.setWorkspaceMode(id, mode);
        value.refreshVersion++;
        publish(id, { workspaceMode: result.mode, modeNotice: null });
      } catch (error) {
        publish(id, { modeError: error instanceof Error ? error.message : "切换模式失败" });
        throw error;
      } finally { publish(id, { modeChanging: false }); }
    },
    send(id: string, text: string, workflowId?: string | null, options?: ChatRequestOptions, attachments?:AttachmentReference[]) {
      const value = entry(id);
      if (value.snapshot.loading || value.snapshot.historyMutation || value.snapshot.pendingApprovals.length > 0 || value.snapshot.pendingInputs.length > 0) return false;
      const revision = start(id);
      const requestOptions = { ...options, workspace_mode: options?.workspace_mode ?? value.snapshot.workspaceMode };
      const messageId = crypto.randomUUID();
      value.optimisticMessageId = messageId;
      publish(id, { run: { ...createInitialAgentRunState(id), connection: "connecting" }, modelRoute: null, recoveryNotice: undefined, interaction: null,
        workspaceMode: requestOptions.workspace_mode,
        lastSubmittedText: text, lastSubmission: { text, workflowId, options: requestOptions, attachments: attachments ?? [] }, messages: [...value.snapshot.messages, { id: messageId, role: "user", content: text, created_at: Date.now(), attachments }] });
      dependencies.sendMessage(text, id, (incoming) => { if (revision === value.revision) event(id, incoming); }, workflowId, requestOptions);
      return true;
    },
    editAnswer(id: string, question: ConversationInput, draft: UserInputAnswer) {
      const { snapshot } = entry(id);
      const current = snapshot.pendingInputs[0];
      if (!sameQuestion(current,question) || question.conversation_id!==id || question.revision !== draft.revision || snapshot.resolving[question.question_id]) return;
      publish(id, {answerDraft:draft});
    },
    answer(id: string, question: ConversationInput, answer: UserInputAnswer) {
      const value = entry(id);
      const current = value.snapshot.pendingInputs[0];
      if (value.streaming || value.snapshot.historyMutation || question.conversation_id !== id ||
        !sameQuestion(current,question) || question.revision!==answer.revision) return false;
      const revision = start(id);
      publish(id, { answerDraft:answer, resolving: { ...value.snapshot.resolving, [question.question_id]: true },
        run: resumeTurn(value.snapshot) });
      try {
        dependencies.answerConversationInput(question.question_id, answer, (incoming) => { if (revision === value.revision) event(id, incoming); }, id);
      } catch (error) {
        if (revision === value.revision) {
          event(id,{type:"error",conversation_id:id,error:error instanceof Error?error.message:"回答未发送，请重试。",request_rejected:true});
          event(id,{type:"stream_end",conversation_id:id});
        }
        return false;
      }
      return true;
    },
    decide(approval: PendingApproval, decision: "approve" | "reject") { return decisions.submit(approval.approval_id, decision); },
    async stop(id: string) {
      const revision = entry(id).revision;
      const result = await dependencies.stopGeneration(id) as {status?:string;error?:string}|null;
      if (revision !== entry(id).revision) return;
      if (result === null || result?.status === "error") {
        publish(id, {error: result?.error || "停止请求失败，请重试。"});
        return;
      }
      entry(id).streamError = null;
      if (activityConversation === id && revision === entry(id).revision) {
        activityConversation = null;
        publishActivity("idle");
      }
      // Keep listening until the backend reports and persists cancellation.
      if (!entry(id).streaming) await refresh(id);
    },
  };
}
