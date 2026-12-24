import {ArrowUpRight, Layers, SlidersHorizontal} from "lucide-react";
import type {ReactNode} from "react";
import type {RuntimeHealth} from "../../api/system";
import type {SystemData} from "../../features/monitor/performance";
import WorkflowApprovalCard from "../workflow/WorkflowApprovalCard";
import WechatSendReview from "../approval/WechatSendReview";
import { wechatSend } from "../../features/software/wechatAction";
import TaskCanvasApproval from "../../features/task-world/capability-picker/TaskCanvasApproval";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { listPendingApprovals } from "../../api/approvals";
import { getIsolationStatus } from "../../api/system";
import type { PendingApproval } from "../../types/approval";
import { Button, Modal } from "../ui";
import { useProductPreferences } from "./useProductPreferences";
import { MONITOR_CARDS } from "./productPreferences";
import { useVisibleRefresh } from "./useVisibleRefresh";
import "./monitoringToolbox.css";

const LABELS: Record<string, string> = { health: "服务版本", processes: "进程", resources: "设备资源", approvals: "审批概况", diagnostics: "诊断" };
export default function MonitoringToolbox({ data, health, active, refreshKey, children }: {
  data: SystemData | null; health: RuntimeHealth | null; active?: number; refreshKey: number; children: ReactNode;
}) {
  const { preferences, loaded, error, save } = useProductPreferences();
  const [layout, setLayout] = useState(preferences.monitor);
  const [saving, setSaving] = useState(false);
  const [approvals, setApprovals] = useState<PendingApproval[] | null | undefined>(undefined);
  const [diagnostics, setDiagnostics] = useState<Record<string, unknown> | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const location = useLocation(); const navigate = useNavigate();
  useEffect(() => { setLayout(preferences.monitor); }, [preferences]);
  const refreshSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    const [pending, diagnostic] = await Promise.allSettled([listPendingApprovals(), getIsolationStatus()]);
    if (refreshSequence.current !== sequence) return;
    setApprovals(pending.status === "fulfilled" ? pending.value : null);
    setDiagnostics(diagnostic.status === "fulfilled" ? diagnostic.value as unknown as Record<string, unknown> : null);
  }, []);
  useVisibleRefresh(refresh);
  useEffect(() => {
    const open = new URLSearchParams(location.search).get("card") === "approvals";
    setApprovalOpen(open);
    if (open) setApprovals(undefined);
  }, [location.search, refresh]);
  const requestedApproval = new URLSearchParams(location.search).get("approval");
  const visibleApprovals = requestedApproval
    ? approvals?.filter(item => item.approval_id === requestedApproval)
    : approvals;
  useEffect(() => { if (approvalOpen || refreshKey) void refresh(); }, [approvalOpen, requestedApproval, refresh, refreshKey]);
  const values: Record<string, string> = {
    health: [health?.version && "应用 " + health.version, health?.policy_version && "策略 " + health.policy_version].filter(Boolean).join(" · ") || "版本暂时不可用",
    processes: typeof data?.process_count === "number" ? `${data.process_count} 个系统进程` : "暂无进程数据",
    resources: Array.isArray(data?.disks) && Array.isArray(data?.gpu) ? data.disks.length + " 个卷 · " + data.gpu.filter(g=>g.name!=="GPU info unavailable").length + " 个 GPU" : "设备资源暂时不可用",
    approvals: approvals === undefined ? "正在读取待审批" : approvals === null ? "暂时无法读取审批状态" : approvals.length === 0 ? "暂无待审批操作" : `${approvals.length} 项待审批`,
    diagnostics: diagnostics ? `进程隔离${diagnostics.process_containment === true ? "可用" : "不可用"} · 受限令牌${diagnostics.restricted_token === true ? "可用" : "不可用"}` : "暂时无法读取隔离状态",
  };
  const enabled = preferences.enabled_modules.includes("monitoring");
  return <>
    <section className="md-panel md-metric md-work" aria-label="待审批状态" data-waiting={!!approvals?.length}>
      <div>
        <h2><Layers/>执行中的任务</h2>
        <strong>{active ?? "—"}</strong>
        <p role="status">{values.approvals}</p>
      </div>
      <button type="button" aria-label="审批入口" onClick={() => setApprovalOpen(true)}>查看审批<ArrowUpRight size={14}/></button>
    </section>
    {children}
    {error && <p role="alert" className="md-alert">{error}</p>}
    <details className="md-panel md-toolbox">
    <summary><SlidersHorizontal size={17}/>监控工具箱<span>布局与诊断</span></summary>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <select aria-label="监控布局模式" value={layout.mode} disabled={!enabled} onChange={(event) => setLayout({ ...layout, mode: event.target.value as "grid" | "free" })}><option value="grid">网格</option><option value="free">自由布局</option></select>
      <Button size="sm" disabled={!loaded || saving || !enabled} onClick={() => { setSaving(true); void save({ ...preferences, monitor: layout }).catch(() => undefined).finally(() => setSaving(false)); }}>保存布局</Button>
    </div>
    {!enabled ? <p>监控模块已禁用，可在侧栏“定制导航”中重新开启。审批入口仍可使用。</p> : <>
      <div className="mb-3 flex flex-wrap gap-2">{MONITOR_CARDS.filter((id) => !layout.cards.some((card) => card.id === id)).map((id) => <button type="button" key={id} onClick={() => setLayout({ ...layout, cards: [...layout.cards, { id, x: 0, y: 0, width: 2, height: 1 }] })}>添加{LABELS[id]}</button>)}</div>
      {layout.cards.length === 0 && <p className="text-sm">工具箱为空，选择需要显示的卡片。</p>}
      <div className={`monitor-toolbox-grid ${layout.mode === "free" ? "monitor-toolbox-free" : ""}`}>
        {layout.cards.map((card, index) => <article key={card.id} style={{ "--card-x": card.x + 1, "--card-y": card.y + 1, "--card-w": card.width, "--card-h": card.height } as CSSProperties} className="monitor-toolbox-card rounded-xl bg-[var(--surface-muted)] p-3">
          <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium">{LABELS[card.id]}</h3><button type="button" aria-label={`移除${LABELS[card.id]}`} onClick={() => setLayout({ ...layout, cards: layout.cards.filter((item) => item.id !== card.id) })}>移除</button></div>
          <p className="my-3 break-words text-sm" aria-live="polite">{values[card.id]}</p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button type="button" disabled={index === 0} aria-label={`前移${LABELS[card.id]}`} onClick={() => { const cards = [...layout.cards]; [cards[index - 1], cards[index]] = [cards[index], cards[index - 1]]; setLayout({ ...layout, cards }); }}>前移</button>
            {(["x", "y", "width", "height"] as const).filter((key) => layout.mode === "free" || ["width", "height"].includes(key)).map((key) => <label key={key}>{({ x: "列", y: "行", width: "宽", height: "高" })[key]}<input aria-label={`${LABELS[card.id]} ${key}`} type="number" className="ml-1 w-12" min={key === "width" || key === "height" ? 1 : 0} max={key === "y" ? 30 : key === "height" ? 3 : key === "x" ? 3 : 4} value={card[key]} onChange={(event) => { const next = { ...card, [key]: Number(event.target.value) }; if (next.x + next.width > 4) next.x = 4 - next.width; setLayout({ ...layout, cards: layout.cards.map((item) => item.id === card.id ? next : item) }); }} /></label>)}
          </div>
        </article>)}
      </div><p className="mt-2 text-xs text-[var(--text-faint)]">设备清单与诊断每 30 秒更新一次。页面隐藏时暂停自动更新。</p>
    </>}
    </details>
    <Modal open={approvalOpen} onClose={() => { setApprovalOpen(false); const params = new URLSearchParams(location.search); if (params.get("card") === "approvals") { params.delete("card"); params.delete("approval"); const search = params.toString(); navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true }); } }} title="待审批操作">
      {approvals === undefined ? <p role="status">正在读取待审批操作…</p>
        : approvals === null ? <p role="alert">暂时无法读取审批，请重试。</p>
        : visibleApprovals?.length === 0 ? <p>{requestedApproval ? "这项审批已处理或已失效。" : "暂无待审批操作。"}</p>
        : visibleApprovals?.map(approval => {
          if (approval.task_graph_id) return <TaskCanvasApproval key={approval.approval_id} approval={approval} onResolved={refresh}/>;
          if (approval.workflow_run_id || approval.task_id) return <WorkflowApprovalCard key={approval.approval_id} approval={approval} onDecision={refresh}/>;
          return <div key={approval.approval_id} className="mb-3">
            {approval.tool_name === wechatSend ? <WechatSendReview args={approval.arguments || {}}/> : <p>{approval.tool_name}</p>}
            <Button variant="secondary" onClick={() => navigate(`/chat/${encodeURIComponent(approval.conversation_id)}`)}>前往对应对话核对并审批</Button>
          </div>;
        })}
      <Button variant="secondary" onClick={() => void refresh()}>刷新审批</Button>
    </Modal>
  </>;
}
