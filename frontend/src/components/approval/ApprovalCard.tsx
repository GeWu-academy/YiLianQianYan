import WorkspaceIcon from "../ui/WorkspaceIcon";
import { useEffect, useRef, useState } from "react";
import type { PendingApproval } from "../../types/approval";
import {
  attestVoiceApprovalDisplayed,
  revokeVoiceApprovalDisplay,
  type VoiceApprovalAttestation,
} from "../../api/voice";
import { useGlobalVoiceContext } from "../../features/voice/GlobalVoiceHost";
import { formatToolDisplayName } from "../chat/toolDisplay";
import { Button } from "../ui";
import { wechatMessage, wechatSend } from "../../features/software/wechatAction";
import WechatSendReview from "./WechatSendReview";

interface ApprovalCardProps {
  approval: PendingApproval;
  resolving?: boolean;
  onApprove: (approval: PendingApproval) => void;
  onReject: (approval: PendingApproval) => void;
}

const SENSITIVE_KEYS = [
  "api_key",
  "apikey",
  "token",
  "password",
  "secret",
  "authorization",
  "cookie",
];

function maskArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      SENSITIVE_KEYS.some((sensitive) => key.toLowerCase().includes(sensitive))
        ? "••••••••"
        : value,
    ]),
  );
}

function riskTone(risk: string): string {
  switch (risk) {
    case "critical":
      return "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-fg)] font-semibold";
    case "high":
      return "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-fg)]";
    case "medium":
      return "border-[var(--warning-border)] bg-[var(--warning-soft)] text-[var(--warning-fg)]";
    case "low":
      return "border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info-fg)]";
    default:
      return "border-[var(--warning-border)] bg-[var(--warning-soft)] text-[var(--warning-fg)]";
  }
}

function cardRiskBorder(risk: string): string {
  switch (risk) {
    case "critical":
      return "border-2 border-[var(--danger-border)] shadow-[var(--shadow-float)]";
    case "high":
      return "border border-[var(--danger-border)] shadow-card-token";
    case "medium":
      return "border border-[var(--warning-border)] shadow-card-token";
    case "low":
      return "border border-[var(--info-border)] shadow-card-token";
    default:
      return "border border-[var(--warning-border)]";
  }
}

function riskLabel(risk: string): string {
  const labels: Record<string, string> = {
    critical: "严重风险",
    high: "高风险",
    medium: "中风险",
    low: "低风险",
  };
  return labels[risk] || "风险待确认";
}

function targetFromArgs(args: Record<string, unknown>): string | null {
  for (const key of ["target", "path", "file", "url", "command"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

export default function ApprovalCard({
  approval,
  resolving = false,
  onApprove,
  onReject,
}: ApprovalCardProps) {
  const { session } = useGlobalVoiceContext();
  const cardRef = useRef<HTMLElement>(null);
  const [voiceProofUnavailable, setVoiceProofUnavailable] = useState(false);
  const isCritical = approval.risk_level === "critical";
  const isSend = approval.tool_name === wechatSend;
  const bundle = approval.tool_name === "install_skill" ? approval.arguments?.package as {files:string[];bytes:number} | undefined : undefined;
  const plan = approval.arguments?.setup as {dependencies:string[]; networks:string[]; steps:{program:string;args:string[];label:string;kind:string;cwd:string}[];notes:string[]} | undefined;
  const incomplete = isSend && !wechatMessage(approval.arguments || {});
  const target = targetFromArgs(approval.arguments || {});
  const maskedArgs = JSON.stringify(maskArgs(approval.arguments || {}), null, 2);

  useEffect(() => {
    if (
      isSend
      || approval.task_graph_id
      || !session
      || session.state === "ended"
      || session.conversational_anchor?.conversation_id !== approval.conversation_id
    ) return;
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const controller = new AbortController();
    let active = true;
    let visible = false;
    let issuing = false;
    let requestStarted = false;
    let displayId = crypto.randomUUID();
    let issued: VoiceApprovalAttestation | null = null;
    const revoke = () => {
      const current = issued;
      if (!current && !requestStarted) return;
      const revokedDisplayId = current?.display_id ?? displayId;
      issued = null;
      requestStarted = false;
      displayId = crypto.randomUUID();
      void revokeVoiceApprovalDisplay(
        approval.approval_id,
        revokedDisplayId,
      ).catch(() => undefined);
    };
    const attest = async () => {
      if (!active || issuing || issued || !visible || document.visibilityState !== "visible") return;
      issuing = true;
      requestStarted = true;
      const requestedDisplayId = displayId;
      try {
        const result = await attestVoiceApprovalDisplayed(
          approval.approval_id,
          session.voice_session_id,
          session.generation,
          requestedDisplayId,
          controller.signal,
        );
        if (!active || !visible || document.visibilityState !== "visible") {
          if (result) {
            void revokeVoiceApprovalDisplay(
              approval.approval_id,
              requestedDisplayId,
            ).catch(() => undefined);
          }
          return;
        }
        issued = result;
        requestStarted = false;
        setVoiceProofUnavailable(!result);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setVoiceProofUnavailable(true);
        }
      } finally {
        issuing = false;
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible) void attest();
      else revoke();
    }, { threshold: 0.5 });
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void attest();
      else revoke();
    };
    observer.observe(element);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      controller.abort();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      revoke();
    };
  }, [
    isSend,
    approval.approval_id,
    approval.conversation_id,
    session?.generation,
    session?.voice_session_id,
    session?.conversational_anchor?.conversation_id,
  ]);

  useEffect(() => {
    if (isSend) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || resolving) return;
      if (!cardRef.current?.contains(document.activeElement)) return;
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl instanceof HTMLElement && activeEl.isContentEditable))
      ) {
        return;
      }
      if (event.key === "y" || event.key === "Y") {
        event.preventDefault();
        onApprove(approval);
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        onReject(approval);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [approval, isSend, onApprove, onReject, resolving]);

  return (
    <section
      ref={cardRef}
      className={`conversation-approval-card overflow-hidden rounded-[var(--radius-lg)] border bg-[var(--surface-solid)] transition-shadow duration-[var(--motion-fast)] ${cardRiskBorder(approval.risk_level)}`}
      aria-label="等待用户确认"
    >
      <div
        className={
          "approval-card-header flex items-center gap-2 border-b px-4 py-3 " +
          (isCritical
            ? "border-[var(--danger-border)] bg-[var(--danger-soft)]"
            : "border-[var(--warning-border)] bg-[var(--warning-soft)]")
        }
      >
        {isCritical ? (
          <WorkspaceIcon name="approval" size={20} variant="mono" className="text-[var(--danger)]" />
        ) : (
          <WorkspaceIcon name="approval" size={20} variant="mono" className="text-[var(--accent-gold)]" />
        )}
        <div>
          <p className="approval-card-title text-sm font-semibold text-[var(--text-primary)]">
            <span className="approval-card-star" aria-hidden="true">✦</span>
            {isSend ? "确认发送微信消息" : "需要你的许可"}
          </p>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {isSend ? "确认后会实际发送，请逐字核对。" : "这一步在得到确认前不会执行"}
          </p>
        </div>
        <span
          className={
            "ml-auto rounded-full border px-2 py-0.5 text-[10px] font-medium " +
            riskTone(approval.risk_level)
          }
        >
          {riskLabel(approval.risk_level)}
        </span>
      </div>

      <div className="approval-card-details space-y-3 px-4 py-3 text-xs">
        {isSend ? <WechatSendReview args={approval.arguments || {}}/> : <div>
          <span className="text-[var(--text-faint)]">操作</span>
          <p className="mt-0.5 font-medium text-[var(--text-primary)]">
            {formatToolDisplayName(approval.tool_name)}
          </p>
        </div>}
        {!isSend && target && (
          <div>
            <span className="text-[var(--text-faint)]">目标</span>
            <p className="mt-0.5 break-all font-mono text-[var(--text-secondary)]">
              {target}
            </p>
          </div>
        )}
        {approval.tool_name === "set_skill_trigger" && <div className="space-y-1 break-words leading-6">
          <strong>{String(approval.arguments.label)}时{approval.arguments.enabled ? "自动加载" : "不再自动加载"}「{String(approval.arguments.name)}」</strong>
          {approval.arguments.enabled===true && (approval.arguments.previous as {name?:string}|null)?.name && <p>当前技能 · {String((approval.arguments.previous as {name:string}).name)}</p>}
          <p>{String(approval.arguments.scope)}</p>
          <p className="break-all text-[var(--text-secondary)]">技能来源 · {String((approval.arguments.skill as {path?:string})?.path)}</p>
        </div>}
        {approval.tool_name === "install_skill" && typeof approval.arguments?.url === "string" && (
          <div className="space-y-1">
            <span className="text-[var(--text-faint)]">技能来源</span>
            <p className="break-all font-mono text-[var(--text-secondary)]">{approval.arguments.url}</p>
            {bundle && plan ? <div className="space-y-2 leading-5">
              <p>新建技能目录，包含 {bundle.files.length} 个文件，共 {(bundle.bytes / 1024).toFixed(1)} KiB。</p>
              {plan.dependencies.length>0 && <p className="break-all">安装依赖 · {plan.dependencies.join("、")}</p>}
              {plan.networks.length>0 && <p className="break-all">依赖源 · {plan.networks.join("、")}</p>}
              {plan.steps.length>0 && <p className="text-[var(--warning-fg)]">批准后会启动本机进程。请先核对文件来源和命令。</p>}
              {plan.steps.filter(step=>step.kind==="smoke"||step.kind==="entry").map(step=><p key={step.args[0]} className="break-all">{step.kind==="smoke"?"运行自检":"检查入口"} · {step.args.join(" ")}</p>)}
              <details>
                <summary className="cursor-pointer">查看文件与执行命令</summary>
                <div className="space-y-2 break-all py-2">
                  {plan.steps.map((step,index)=><div key={index}><strong>{step.label}</strong><p>{step.cwd}</p>
                    <code className="whitespace-pre-wrap">{[step.program,...step.args].map(value=>JSON.stringify(value)).join(" ")}</code></div>)}
                  <p className="whitespace-pre-wrap font-mono">{bundle.files.join("\n")}</p>
                </div>
              </details>
              {plan.notes.map(note=><p key={note}>{note}</p>)}
            </div> : <p className="leading-5">只新建 SKILL.md，已有同名技能会保留。不会运行仓库脚本。</p>}
            {typeof approval.arguments.sha256 === "string" && <p className="break-all font-mono text-[var(--text-secondary)]">SHA-256 {approval.arguments.sha256}</p>}
          </div>
        )}
        {approval.reason && (
          <div>
            <span className="text-[var(--text-faint)]">原因</span>
            <p className="mt-0.5 leading-5 text-[var(--text-secondary)]">
              {approval.reason}
            </p>
          </div>
        )}

        <details className="approval-card-technical rounded-lg border border-[var(--border-soft)] bg-[var(--surface-muted)] px-3 py-2">
          <summary className="cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            查看技术详情
          </summary>
          <dl className="mt-2 space-y-2 font-mono text-[11px]">
            <div>
              <dt className="font-sans text-[var(--text-faint)]">Tool Name</dt>
              <dd className="mt-0.5 break-all text-[var(--text-secondary)]">
                {approval.tool_name}
              </dd>
            </div>
            {typeof approval.arguments?.command === "string" && (
              <div>
                <dt className="font-sans text-[var(--text-faint)]">Command</dt>
                <dd className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-[var(--border-soft)] bg-[var(--code-bg)] p-2 text-xs font-mono text-[var(--code-text)] shadow-inner">
                  {approval.arguments.command}
                </dd>
              </div>
            )}
            <div>
              <dt className="font-sans text-[var(--text-faint)]">Arguments</dt>
              <dd className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-[var(--border-soft)] bg-[var(--code-bg)] p-2 text-xs font-mono text-[var(--code-text)] shadow-inner">
                {maskedArgs}
              </dd>
            </div>
          </dl>
        </details>

        <div className="approval-card-actions flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            size="sm"
            variant="secondary"
            loading={resolving}
            loadingLabel="提交中…"
            disabled={resolving}
            onClick={() => onReject(approval)}
            aria-label={isSend ? "拒绝发送" : "拒绝此次工具操作"}
          >
            {isSend ? "拒绝发送" : <>拒绝 <kbd className="ml-1 text-[10px] opacity-75 font-mono">N</kbd></>}
          </Button>
          <Button
            size="sm"
            loading={resolving}
            loadingLabel="提交中…"
            disabled={resolving || incomplete}
            onClick={() => onApprove(approval)}
            aria-label={isSend ? "仅发送这一条" : "允许此次工具操作"}
          >
            {isSend ? "仅发送这一条" : <>允许本次 <kbd className="ml-1 text-[10px] opacity-80 font-mono">Y</kbd></>}
          </Button>
        </div>
        {!isSend && voiceProofUnavailable ? (
          <p className="text-[11px] text-[var(--text-faint)]" role="status">
            语音确认暂不可用，请使用卡片按钮。
          </p>
        ) : null}
      </div>
    </section>
  );
}
