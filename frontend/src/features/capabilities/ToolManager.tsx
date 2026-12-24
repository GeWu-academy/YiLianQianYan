import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { RefreshCw, Wrench } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { listTools, type RuntimeTool } from "../../api/system";
import type { TurnTools } from "../../api/chat";
import { chatRuntime } from "../execution/chatRuntime";
import { formatToolDisplayName } from "../../components/chat/toolDisplay";
import { Badge, Button, EmptyState, ErrorState, Input, Select } from "../../components/ui";
import "./toolManager.css";
import "./capabilityNavigation.css";

const riskLabels = { low: "低风险", medium: "中风险", high: "高风险", critical: "关键风险" };
// Mirrors system_matches in harness_profiles. Search and code tools without
// a dedicated system group must not be advertised as included in one.
const TOOL_GROUPS = [
  { id: "desktop", label: "操作电脑", matches: (name: string) => ["screenshot", "mouse", "keyboard", "process", "bash", "open_application"].includes(name) || name.startsWith("software_") },
  { id: "browser", label: "浏览网页", matches: (name: string) => ["open_url","web_fetch","http_request"].includes(name) || name.startsWith("visible_browser_") },
  { id: "files", label: "管理文件", matches: (name: string) => ["read_file", "write_file", "edit_file", "glob", "grep", "install_skill"].includes(name) },
  { id: "memory", label: "管理记忆", matches: (name: string) => name.endsWith("_memory") || name.endsWith("_memories") },
  { id: "planning", label: "任务与技能", matches: (name: string) => ["ask_user", "write_todos", "schedule_todo", "load_skill", "list_skills", "set_skill_trigger"].includes(name) },
];

export function systemGroupFor(name: string) {
  return TOOL_GROUPS.find(group => group.matches(name));
}

type DirectoryTool = RuntimeTool | {
  name: string;
  description: string;
  risk_level?: never;
  requires_approval?: never;
  parameters?: never;
};

function turnDescription(name: string) {
  if (name === "update_memory") return "按用户要求纠正或撤回记忆，需要本轮提供此工具并能访问对应记忆。";
  if (name === "run_workflow") return "运行当前对话绑定的工作流，需要本轮提供此工具并已绑定对应工作流。";
  return "此工具来自本轮清单，当前全局目录没有提供它的详细信息。";
}

export function directoryTools(registered: RuntimeTool[], turn: TurnTools | null): DirectoryTool[] {
  if (!turn?.available_tools) return registered;
  const tools = new Map<string, DirectoryTool>(registered.map(tool => [tool.name, tool]));
  const names = [...turn.available_tools, ...Object.keys(turn.unavailable_tool_reasons ?? {})];
  for (const name of names) {
    if (!tools.has(name)) tools.set(name, {name, description: turnDescription(name)});
  }
  return [...tools.values()];
}

const turnLabels = { included: "本轮已提供", excluded: "本轮未提供", unknown: "本轮状态未知" };
function turnStatus(name: string, turn: TurnTools | null) {
  if (!turn?.available_tools) return "unknown";
  return turn.available_tools.includes(name) ? "included" : "excluded";
}

export function ToolTurnDetails({ tool, turn, conversationId }: {
  tool: DirectoryTool; turn: TurnTools | null; conversationId: string | null;
}) {
  const status = turnStatus(tool.name, turn);
  const reason = turn?.unavailable_tool_reasons?.[tool.name];
  const group = systemGroupFor(tool.name);
  const chat = conversationId ? "/chat/" + encodeURIComponent(conversationId) + "?review=1" : "/chat";
  return <section aria-label="本轮使用条件" className="space-y-2 rounded-xl bg-[var(--surface-muted)] p-3 text-sm leading-6">
    <div className="flex flex-wrap gap-2">
      <Badge tone={status === "included" ? "success" : status === "excluded" ? "warning" : "default"}>{turnLabels[status]}</Badge>
      {tool.risk_level ? <Badge tone={tool.risk_level === "high" || tool.risk_level === "critical" ? "warning" : "default"}>{riskLabels[tool.risk_level]}</Badge>
        : <Badge>本轮快照</Badge>}
    </div>
    {!tool.parameters && <p>快照只记录本轮工具范围。风险、参数和审批要求请以实际请求为准。</p>}
    {status === "unknown" && <p>没有本轮清单。请从对话的「执行轨迹 → 本轮工具」进入目录。</p>}
    {status === "excluded" && <>
      <p>{reason || "本轮没有向模型提供此工具，服务端未返回具体原因。"}</p>
      {turn?.reasons?.includes("manual_chat") && <p>在对话中切换到自动或工作模式，再发送请求。</p>}
      <details>
        <summary>如何调整工具范围</summary>
        <p>请先核对当前角色与能力组合。{tool.name === "run_workflow"
          ? "检查该组合是否绑定了要运行的工作流。"
          : group ? "可在「能力组合 → 工具组」核对「" + group.label + "」组或自定义工具组。"
          : "该工具没有专用默认组。请在「能力组合 → 工具组」检查自定义工具组是否包含它。"}调整从下一轮生效，系统仍会按请求选择工具。</p>
      </details>
    </>}
    {status === "included" && <p>本轮已向模型提供此工具。实际执行仍需通过权限检查。</p>}
    {tool.name === "open_application" ? <p>在对话中指定本机应用，例如「打开计算器」。{tool.requires_approval && "默认需要审批。"}请在「执行轨迹」核对应用名称后再确认。窗口切到前台并通过验证才算打开成功。</p>
      : tool.requires_approval && <p>此工具默认需要审批。请在对话的「执行轨迹」核对操作与参数后确认。</p>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--accent-primary)]">
      <Link to={chat}>{conversationId ? "返回对话" : "前往对话"}</Link>
      {status !== "included" && <Link to="/capabilities?category=harness">查看能力组合</Link>}
      <Link to="/settings?section=permissions">权限设置</Link>
      {tool.name === "open_application" && <Link to="/setup?permissions=1">设备权限</Link>}
      <Link to="/logs">执行记录</Link>
    </div>
  </section>;
}

export default function ToolManager({ initialTool }: { initialTool?: string }) {
  const [params, setParams] = useSearchParams();
  const conversationId = params.get("conversation");
  const subscribe = useCallback((listener: () => void) => conversationId ? chatRuntime.subscribe(conversationId, listener) : () => {}, [conversationId]);
  const turn = useSyncExternalStore(subscribe, () => conversationId ? chatRuntime.snapshot(conversationId).interaction : null, () => null);
  const [registered, setTools] = useState<RuntimeTool[]>([]);
  const tools = useMemo(() => directoryTools(registered, turn), [registered, turn]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [risk, setRisk] = useState("all");
  const [group, setGroup] = useState("all");
  const [scope, setScope] = useState("all");
  const [selected, setSelected] = useState(initialTool ?? null);
  const reload = useCallback(async () => {
    setLoading(true); setError("");
    const result = await listTools();
    if (result.ok) setTools(result.data); else setError(result.error);
    setLoading(false);
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { if (initialTool && initialTool !== selected) { setSelected(initialTool); setQuery(""); setRisk("all"); setGroup("all"); setScope("all"); } }, [initialTool]);
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    const selectedGroup = TOOL_GROUPS.find(item => item.id === group);
    return tools.filter(tool => (!selectedGroup || selectedGroup.matches(tool.name))
      && (!turn?.available_tools || scope === "all" || turnStatus(tool.name, turn) === scope)
      && (risk === "all" || tool.risk_level === risk)
      && `${tool.name} ${formatToolDisplayName(tool.name)} ${tool.description}`.toLowerCase().includes(value));
  }, [tools, query, risk, group, scope, turn]);
  const tool = tools.find(item => item.name === selected);
  return <section className="tool-manager" aria-label="运行时工具">
    <div className="flex flex-wrap gap-2" role="group" aria-label="默认工具组">
      {[{ id: "all", label: "全部工具" }, ...TOOL_GROUPS].map(item => <Button key={item.id} size="sm"
        variant={group === item.id ? "secondary" : "ghost"} aria-pressed={group === item.id}
        onClick={() => { setGroup(item.id); setSelected(null); }}>{item.label}</Button>)}
    </div>
    <div className="capability-workbench-toolbar">
      <Input aria-label="搜索工具" placeholder="搜索工具名称或用途…" value={query} onChange={event => setQuery(event.target.value)} />
      {turn?.available_tools && <Select aria-label="本轮工具筛选" value={scope} onChange={event => setScope(event.target.value)}
        options={[{value:"all",label:"全部状态"},{value:"included",label:turnLabels.included},{value:"excluded",label:turnLabels.excluded}]} />}
      <Select aria-label="工具风险筛选" value={risk} onChange={event => setRisk(event.target.value)} options={[{value:"all",label:"全部风险"},...Object.entries(riskLabels).map(([value,label])=>({value,label}))]} />
      <Button variant="secondary" onClick={() => void reload()} disabled={loading} aria-label="刷新工具"><RefreshCw size={15} />刷新</Button>
    </div>
    {error && <ErrorState title="工具读取失败" description={error} onRetry={() => void reload()} />}
    <div className="capability-resource-split">
      <div className="capability-resource-list" aria-label="工具列表">
        <p className="capability-list-caption">{filtered.length} / {tools.length} 个工具{tools.length > registered.length && ` · 含 ${tools.length-registered.length} 个本轮快照条目`}</p>
        {loading ? <p role="status">正在读取工具…</p> : filtered.length ? filtered.map(item => {
          const status = turnStatus(item.name, turn);
          return <button type="button" key={item.name} className="capability-resource-row tool-manager-row" aria-current={selected === item.name ? "true" : undefined}
            onClick={() => { setSelected(item.name); setParams(current => { const next = new URLSearchParams(current); next.set("tool", item.name); return next; }, { replace:true }); }}>
            <span className="capability-resource-name"><Wrench size={15} /><strong>{formatToolDisplayName(item.name)}</strong></span>
            <span>{item.description}</span>
            <small><b className={status === "included" ? "text-[var(--success-fg)]" : status === "excluded" ? "text-[var(--warning-fg)]" : ""}>{turnLabels[status]}</b> · {item.risk_level ? riskLabels[item.risk_level] : "本轮快照"}{item.requires_approval && " · 需审批"}</small>
          </button>;
        }) : !error && <EmptyState title="没有匹配的工具" />}
      </div>
      <div className="capability-resource-detail tool-manager-detail" aria-label="工具详情">{tool ? <>
        <h3>{formatToolDisplayName(tool.name)}</h3><p>{tool.description}</p>
        <ToolTurnDetails tool={tool} turn={turn} conversationId={conversationId} />
        {tool.parameters ? <details><summary>技术详情与调用参数</summary><code>{tool.name}</code><pre>{JSON.stringify(tool.parameters, null, 2)}</pre></details> : <code>{tool.name}</code>}
      </> : <EmptyState title={selected && !loading && !error ? "当前运行时未找到此工具" : "选择一个工具"} description={turn?.available_tools ? "查看本轮状态、权限要求与实际参数。" : "从对话的「执行轨迹 → 本轮工具」进入可查看本轮使用范围。"} />}</div>
    </div>
  </section>;
}
