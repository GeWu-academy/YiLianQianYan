import { lazy, Suspense, useId, useState } from "react";
import { ArrowUpLeft, RefreshCw } from "lucide-react";
import { Tabs } from "../ui";
import PaperBoat from "../ui/PaperBoat";
import { inspirations } from "./inspirations";
import type { ComposerSuggestion } from "./composerSuggestion";
import "./chatWorkspace.css";
import type { AgentRunState } from "../../features/execution/model";
import type { PendingApproval } from "../../types/approval";
import {
  AGENT_STATUS_LABELS,
  resolveAgentStatus,
  type AgentStatus,
} from "./agentStatus";
import ChatInput, { type RestoredComposerDraft } from "./ChatInput";
import type { ChatRequestOptions, WorkspaceMode } from "./chatRequestOptions";
import type { ChatVoiceControls } from "../../features/voice/ChatVoiceInput";

interface WorkbenchHomeProps {
  conversationId?: string | null;
  connection: AgentRunState["connection"];
  pendingApprovals: PendingApproval[];
  isLoading: boolean;
  finished?: boolean;
  onSend: (text: string, resourceIds?: string[], options?: ChatRequestOptions) => void | boolean | Promise<void | boolean>;
  onStop: () => void;
  initialAgentId?: string;
  suggestedText?: ComposerSuggestion;
  onTextUsed?: () => void;
  restoredDraft?: RestoredComposerDraft | null;
  inputDisabled?: boolean;
  onHint: (text: string) => void;
  onOpenCurrentTask: () => void;
  chatVoiceControls?: ChatVoiceControls | null;
  onRequestGlobalVoiceSession?: () => void;
  workspaceMode?: WorkspaceMode;
  onWorkspaceModeChange?: (mode: WorkspaceMode) => Promise<void>;
  modeChanging?: boolean;
  modeError?: string | null;
}

const batchSize = 3;
const CompanionOpening = lazy(() => import("../../features/proactive/CompanionOpening"));

function InspirationPicker({ onHint, disabled }: { onHint: (text: string) => void; disabled: boolean }) {
  const panelId = useId();
  const [group, setGroup] = useState(inspirations[0]);
  const [start, setStart] = useState(0);
  const tabs = inspirations.map(({id, label, icon}) => ({ id: panelId + id, label, icon, panelId }));
  const choices = group.prompts.slice(start, start + batchSize);

  return <section className="chat-inspiration" aria-label="对话灵感">
    <div className="inspiration-bar">
      <Tabs tabs={tabs} className="inspiration-tabs" aria-label="灵感分类" activeId={panelId + group.id}
        onChange={id => {
          setGroup(inspirations[tabs.findIndex(tab => tab.id === id)]);
          setStart(0);
        }}/>
      <button type="button" className="inspiration-refresh" aria-label="换一批灵感" title="换一批灵感"
        onClick={() => setStart(index => (index + batchSize) % group.prompts.length)}>
        <RefreshCw key={start} size={14} aria-hidden="true" /><span>换一批</span>
      </button>
    </div>
    <div id={panelId} className="home-quick-actions" role="tabpanel" aria-labelledby={"tab-" + panelId + group.id}
      aria-live="polite" aria-atomic="true">
      {choices.map(({ icon: Icon, title, text }) => (
        <button key={title} type="button" className="home-quick-action" title={text}
          onClick={() => onHint(text)} disabled={disabled}>
          <Icon size={17} aria-hidden="true" />
          <span>{title}</span>
          <ArrowUpLeft size={17} aria-hidden="true" />
        </button>
      ))}
    </div>
  </section>;
}

const STATUS_META: Record<
  AgentStatus,
  { label: string; dotClass: string; pulse?: boolean }
> = {
  idle: {
    label: AGENT_STATUS_LABELS.idle,
    dotClass: "bg-[var(--text-faint)]",
  },
  running: {
    label: AGENT_STATUS_LABELS.running,
    dotClass: "bg-[var(--accent-primary)]",
    pulse: true,
  },
  approval: {
    label: AGENT_STATUS_LABELS.approval,
    dotClass: "bg-[var(--accent-gold)]",
    pulse: true,
  },
  finished: {
    label: AGENT_STATUS_LABELS.finished,
    dotClass: "bg-[var(--text-faint)]",
  },
  error: {
    label: AGENT_STATUS_LABELS.error,
    dotClass: "bg-[var(--danger)]",
  },
};

export default function WorkbenchHome({
  conversationId,
  connection,
  pendingApprovals,
  isLoading,
  finished = false,
  onSend,
  onStop,
  initialAgentId,
  suggestedText,
  onTextUsed,
  restoredDraft,
  inputDisabled,
  onHint,
  onOpenCurrentTask,
  chatVoiceControls,
  onRequestGlobalVoiceSession,
  workspaceMode,
  onWorkspaceModeChange,
  modeChanging,
  modeError,
}: WorkbenchHomeProps) {
  const status = resolveAgentStatus({
    connection,
    hasApproval: pendingApprovals.length > 0,
    isLoading,
    finished,
  });
  const statusMeta = STATUS_META[status];
  const taskShortcutLabel = conversationId ? "打开当前任务" : "打开任务工作流";

  return (
    <div className="chat-welcome scrollbar-thin relative min-h-0 flex-1 overflow-y-auto">
      <div className="home-content relative flex min-h-full flex-col items-center">
        <div className="home-hero">
          <button
            type="button"
            onClick={onOpenCurrentTask}
            aria-label={taskShortcutLabel}
            title={taskShortcutLabel}
            className="home-brand-button"
          >
            <PaperBoat size={56} />
          </button>
          <h1>今天想一起做点什么？</h1>
        </div>

        {status !== "idle" && <div
          className="home-status flex items-center gap-2 rounded-full border border-[var(--border-soft)] bg-[var(--surface-solid)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] shadow-[var(--shadow-card)]"
          aria-live="polite"
        >
          <span
            className={`inline-block h-2 w-2 rounded-full ${statusMeta.dotClass} ${
              statusMeta.pulse ? "animate-pulse" : ""
            }`}
          />
          {statusMeta.label}
        </div>}

        <ChatInput
          workspaceMode={workspaceMode}
          onWorkspaceModeChange={onWorkspaceModeChange}
          modeChanging={modeChanging}
          modeError={modeError}
          conversationId={conversationId}
          onSend={onSend}
          isLoading={isLoading}
          onStop={onStop}
          initialAgentId={initialAgentId}
          suggestedText={suggestedText}
          onTextUsed={onTextUsed}
          restoredDraft={restoredDraft}
          disabled={inputDisabled}
          chatVoiceControls={chatVoiceControls}
          onRequestGlobalVoiceSession={onRequestGlobalVoiceSession}
        />

        {!conversationId && !isLoading && !inputDisabled && !pendingApprovals.length && !initialAgentId &&
          <Suspense fallback={null}><CompanionOpening /></Suspense>}
        <InspirationPicker onHint={onHint} disabled={Boolean(inputDisabled || isLoading)} />
      </div>
    </div>
  );
}
