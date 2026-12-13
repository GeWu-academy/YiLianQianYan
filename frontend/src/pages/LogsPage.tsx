import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import { ArrowDown, Check, Clipboard, Copy, Download, Pause, Play, RefreshCw, ScrollText, Trash2 } from "lucide-react";
import { getLogs, type LogEntry } from "../api/client";
import {
  Modal,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
  Button,
  Badge,
  ConfirmDialog,
  Select,
  KeyValueRow,
  CodeBlock,
  Tabs,
} from "../components/ui";
import { closeDetailsOnEscape, useContentTransition } from "../components/ui/surfaceMotion";
import PageShell from "../components/layout/PageShell";
import { formatLogLevel, formatLogTimestamp } from "../components/system";
import ToolDiagnosticsPanel from "../features/logs/ToolDiagnosticsPanel";

function highlightMatch(text: string, query: string) {
  if (!query) return text;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length <= 1) return text;
  return parts.map((part, index) =>
    part.toLowerCase() === query.toLowerCase() ? (
      <mark key={index} className="ui-opt-log-highlight">{part}</mark>
    ) : (
      part
    )
  );
}

function isSameEntry(a: LogEntry | null | undefined, b: LogEntry | null | undefined) {
  if (!a || !b) return false;
  return a.timestamp === b.timestamp && a.level === b.level && a.source === b.source && a.message === b.message;
}

function LogRow({
  entry,
  selected,
  searchQuery,
  moduleLabel,
  onOpen,
}: {
  entry: LogEntry;
  selected: boolean;
  searchQuery: string;
  moduleLabel: string;
  onOpen: () => void;
}) {
  const level = formatLogLevel(entry.severity ?? entry.level);
  const isWarn = (entry.severity || entry.level)?.toLowerCase() === "warn";
  const isError = (entry.severity || entry.level)?.toLowerCase() === "error";

  return (
    <div
      className={`system-log-row group ${selected ? "ui-opt-log-selected" : ""} ${isError ? "ui-opt-log-error" : isWarn ? "ui-opt-log-warn" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`查看 ${level.label} 日志：${entry.message}`}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <time className="system-log-time" dateTime={new Date(entry.timestamp).toISOString()}>{formatLogTimestamp(entry.timestamp)}</time>
      <Badge tone={level.tone}>{level.label}</Badge>
      <span className="system-log-source" title={entry.source}>{highlightMatch(moduleLabel, searchQuery)}</span>
      <span className="system-log-message">{highlightMatch(entry.message, searchQuery)}</span>
      <button
        type="button"
        className="system-log-copy"
        aria-label="复制日志内容"
        title="复制日志内容"
        onClick={(event) => {
          event.stopPropagation();
          void navigator.clipboard?.writeText(entry.message);
        }}
      >
        <Clipboard className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function LogsPage() {
  const [activeView, setActiveView] = useState("system");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [filterLevel, setFilterLevel] = useState("");
  const [filterSource, setFilterSource] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [total, setTotal] = useState(0);
  const [sourceOptions, setSourceOptions] = useState<string[]>([]);
  const [filterModule, setFilterModule] = useState("");
  const [moduleDirectory, setModuleDirectory] = useState<Array<{id:string;label:string;count:number}>>([]);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [directoryQuery, setDirectoryQuery] = useState("");
  const requestVersion = useRef(0);
  const levelOptions = ["error","warn","info","debug"];
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<LogEntry | null>(null);
  const [copiedDetail, setCopiedDetail] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const logActions = useRef<HTMLDetailsElement>(null);
  const [activeLogIndex, setActiveLogIndex] = useState<number>(-1);
  const listRef = useRef<HTMLDivElement>(null);
  const logPanel = useContentTransition<HTMLDivElement>(activeView);
  const readingPosition = useRef(0);

  const fetchLogs = useCallback(async () => {
    if (activeView !== "system") return;
    const version = ++requestVersion.current;
    const response = await getLogs({ count: 500, severity: filterLevel || undefined,
      source: filterSource || undefined, module: filterModule || undefined, q: searchQuery.trim() || undefined });
    if (version !== requestVersion.current) return;
    setLoading(false);
    if (!response) { setLoadError("日志暂时无法加载"); return; }
    setLoadError(""); setEntries(response.entries); setTotal(response.total);
    setSourceOptions(response.sources); setModuleDirectory(response.modules ?? []);
  }, [activeView, filterLevel, filterModule, filterSource, searchQuery]);

  useEffect(() => {
    setLoading(true);
    const timeout = window.setTimeout(() => void fetchLogs(), 160);
    return () => { ++requestVersion.current; window.clearTimeout(timeout); };
  }, [fetchLogs]);
  useEffect(() => {
    if (paused || activeView !== "system") return;
    const timer = window.setInterval(() => void fetchLogs(), 2500);
    return () => window.clearInterval(timer);
  }, [fetchLogs, paused, activeView]);

  useEffect(() => {
    if (autoScroll && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [activeView, entries, autoScroll]);

  useLayoutEffect(() => {
    if (listRef.current && !autoScroll) listRef.current.scrollTop = readingPosition.current;
  }, [activeView]);

  const visibleEntries = entries;
  const handleFilterChange = (setter: (value: string) => void, value: string) => {
    ++requestVersion.current;
    setLoading(true);
    setter(value);
    readingPosition.current = 0;
    setEntries([]);
    setTotal(0);
    setLoadError("");
  };

  const handleScroll = () => {
    if (!listRef.current) return;
    const element = listRef.current;
    readingPosition.current = element.scrollTop;
    setAutoScroll(element.scrollHeight - element.scrollTop - element.clientHeight < 40);
  };

  const scrollToLatest = () => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
      setAutoScroll(true);
    }
  };

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
      return;
    }
    if (visibleEntries.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveLogIndex((prev) => {
        const next = Math.min(visibleEntries.length - 1, prev + 1);
        if (selectedEntry) {
          setSelectedEntry(visibleEntries[next]);
        }
        return next;
      });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveLogIndex((prev) => {
        const next = Math.max(0, prev - 1);
        if (selectedEntry) {
          setSelectedEntry(visibleEntries[next]);
        }
        return next;
      });
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (activeLogIndex >= 0 && activeLogIndex < visibleEntries.length) {
        setSelectedEntry(visibleEntries[activeLogIndex]);
      }
    }
  };

  const clearLogs = async () => {
    ++requestVersion.current;
    const response = await getLogs({ drain: true });
    if (!response) {
      setLoadError("日志暂时无法加载");
      return;
    }
    setEntries([]); setTotal(0); setSourceOptions([]); setLoadError("");
    await fetchLogs();
  };

  const copyFullLog = async (entry: LogEntry) => {
    const fullText = `[${formatLogTimestamp(entry.timestamp)}] [${entry.level.toUpperCase()}] [${entry.source || "system"}] ${entry.message}`;
    try { await navigator.clipboard.writeText(fullText); }
    catch { setLoadError("无法访问剪贴板，请选择日志正文复制。"); return; }
    setCopiedDetail(true);
    window.setTimeout(() => setCopiedDetail(false), 2000);
  };

  return (
    <PageShell
      variant="workspace"
      title="日志"
      className="ui-opt-logs system-center-page page-canvas flex h-full min-h-0 flex-col"
      contentClassName="p-0 flex flex-col flex-1 min-h-0 overflow-hidden"
      actions={activeView === "system" ? (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void fetchLogs()} aria-label="刷新日志">
            <RefreshCw className="h-3.5 w-3.5" />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => { if (!paused && !loading) ++requestVersion.current; setPaused(value => !value); }} aria-pressed={paused}>
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {paused ? "继续" : "暂停"}
          </Button>
          <details ref={logActions} className="relative text-sm ui-detail-menu" onKeyDown={closeDetailsOnEscape}>
            <summary className="focus-ring-token cursor-pointer rounded-md border border-[var(--border-soft)] bg-[var(--surface-solid)] px-2 py-1.5">更多操作</summary>
            <div className="glass-popup absolute right-0 top-full z-10 mt-1 grid w-max gap-1 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-solid)] p-1.5 shadow-lg">
              <Button variant="ghost" size="sm" disabled={!visibleEntries.length} onClick={() => {
                const url = URL.createObjectURL(new Blob([JSON.stringify(visibleEntries, null, 2)], { type: "application/json;charset=utf-8" }));
                const link = document.createElement("a"); link.href = url; link.download = "yilian-system-logs.json"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}><Download className="h-3.5 w-3.5" />导出当前记录</Button>
              <Button variant="ghost" size="sm" onClick={() => {
                logActions.current?.querySelector("summary")?.focus();
                logActions.current?.removeAttribute("open");
                setConfirmClearOpen(true);
              }}><Trash2 className="h-3.5 w-3.5" />清空日志</Button>
            </div>
          </details>
        </div>
      ) : undefined}
    >
      <div className="shrink-0 px-4 pt-3"><Tabs tabs={[{ id: "tools", label: "工具执行", panelId: false }, { id: "system", label: "系统日志", panelId: false }]} activeId={activeView} onChange={id => { setActiveView(id); setSelectedEntry(null); }} /></div>
      {activeView === "tools" ? <div className="flex min-h-0 flex-1 flex-col" ref={logPanel}><ToolDiagnosticsPanel /></div> : <>
      <div ref={logPanel} className="system-logs-surface relative min-h-0 flex-1 overflow-hidden px-4 pb-4 pt-3 flex flex-col gap-3">
        {/* Streamlined search and filter bar inside body */}
        <div className="system-logs-toolbar flex flex-wrap items-center gap-2.5 shrink-0 pb-1">
          <Input
            aria-label="搜索日志"
            placeholder="搜索消息、来源或模块…"
            value={searchQuery}
            onChange={(event) => handleFilterChange(setSearchQuery, event.target.value)}
            className="system-log-search flex-1 max-w-xs"
          />
          <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => {setDirectoryQuery("");setDirectoryOpen(true);}}>
            模块目录 · {moduleDirectory.find(item => item.id === filterModule)?.label ?? "全部"}
          </Button>
          <Select
            size="sm"
            aria-label="按日志级别筛选"
            value={filterLevel}
            onChange={(event) => handleFilterChange(setFilterLevel, event.target.value)}
            className="w-28"
            options={[
              { value: "", label: "全部级别" },
              ...levelOptions.map((level) => ({
                value: level,
                label: formatLogLevel(level).label,
              })),
            ]}
          />
          <Select
            size="sm"
            aria-label="按日志来源筛选"
            value={filterSource}
            onChange={(event) => handleFilterChange(setFilterSource, event.target.value)}
            className="w-32"
            options={[
              { value: "", label: "全部来源" },
              ...sourceOptions.map((source) => ({
                value: source,
                label: source,
              })),
            ]}
          />
        </div>
        {loadError ? (
          <ErrorState
            title="日志暂时无法加载"
            description="请稍后重新尝试。"
            action={<Button variant="secondary" onClick={() => void fetchLogs()}>重试</Button>}
          />
        ) : null}
        {loading && entries.length === 0 ? (
          <div className="system-log-list" aria-label="正在加载日志">
            {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
          </div>
        ) : null}
        {!loading && !loadError && visibleEntries.length === 0 ? (
          <EmptyState icon={<ScrollText className="h-8 w-8" />} title={filterLevel || filterModule || filterSource || searchQuery ? "没有符合条件的日志" : "暂时没有日志记录。"} description="这里只记录本次服务运行的模块操作。可调整筛选，历史工具调用可在工具执行中查看。" />
        ) : null}
        {visibleEntries.length > 0 ? (
          <div
            ref={listRef}
            onScroll={handleScroll}
            onKeyDown={handleListKeyDown}
            tabIndex={0}
            className="system-log-list min-h-0 overflow-y-auto scrollbar-thin outline-none"
            aria-label="日志列表"
          >
            {visibleEntries.map((entry, index) => (
              <LogRow
                key={`${entry.timestamp}-${entry.source}-${index}`}
                entry={entry}
                selected={isSameEntry(entry, selectedEntry) || index === activeLogIndex}
                searchQuery={searchQuery}
                moduleLabel={moduleDirectory.find(item=>item.id===entry.module)?.label || entry.source || "—"}
                onOpen={() => {
                  setActiveLogIndex(index);
                  setSelectedEntry(entry);
                }}
              />
            ))}
          </div>
        ) : null}

        {!autoScroll && visibleEntries.length > 0 ? (
          <button
            type="button"
            className="ui-opt-scroll-bottom-btn"
            onClick={scrollToLatest}
            aria-label="回到最新日志"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            回到最新
          </button>
        ) : null}

        <div className="system-logs-footer">
          <span>本次运行 · 显示 {visibleEntries.length} 条 / 符合筛选 {total} 条</span>
          <span>{paused ? "已暂停" : "自动刷新中"}</span>
          <span>{autoScroll ? "自动滚动" : "滚动锁定"}</span>
        </div>
      </div>

      <Modal open={directoryOpen} layout="editor" title="日志模块目录" onClose={() => setDirectoryOpen(false)}>
        <Input aria-label="检索模块" placeholder="输入模块名称" value={directoryQuery} onChange={event=>setDirectoryQuery(event.target.value)}/>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {[{id:"",label:"全部模块",count:moduleDirectory.reduce((sum,item)=>sum+item.count,0)},...moduleDirectory]
            .filter(item=>(item.label+" "+item.id).toLowerCase().includes(directoryQuery.trim().toLowerCase())).map(item=>
              <Button key={item.id} variant="secondary" size="sm" aria-pressed={filterModule===item.id} onClick={()=>{
                if (item.id !== filterModule) handleFilterChange(setFilterModule,item.id);
                setDirectoryOpen(false);
              }}>{item.label} · {item.count}</Button>)}
        </div>
        {directoryQuery.trim() && !moduleDirectory.some(item=>(item.label+" "+item.id).toLowerCase().includes(directoryQuery.trim().toLowerCase())) && !"全部模块".includes(directoryQuery.trim()) && <p role="status">没有匹配的模块。</p>}
      </Modal>
      <Modal open={selectedEntry !== null} layout="editor" title="日志详情" size="lg" onClose={() => setSelectedEntry(null)}>
        {selectedEntry ? (
          <div className="system-log-detail space-y-4 p-4">
            <div className="divide-y divide-[var(--border-soft)] rounded-[var(--radius-md)] border border-[var(--border-soft)] bg-[var(--surface-solid)] px-3 py-1">
              <KeyValueRow label="时间" value={formatLogTimestamp(selectedEntry.timestamp)} mono />
              <KeyValueRow label="级别" value={formatLogLevel(selectedEntry.severity ?? selectedEntry.level).label} />
              <KeyValueRow label="模块" value={moduleDirectory.find(item => item.id === selectedEntry.module)?.label ?? selectedEntry.module ?? "其他来源"}/>
              <KeyValueRow label="来源" value={selectedEntry.source || "—"} copyable={selectedEntry.source || undefined} />
            </div>
            <section aria-labelledby="log-message-title" className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 id="log-message-title" className="text-xs font-semibold text-[var(--text-secondary)]">消息内容</h3>
                <Button variant="secondary" size="sm" onClick={() => copyFullLog(selectedEntry)}>
                  {copiedDetail ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedDetail ? "已复制" : "复制完整日志"}
                </Button>
              </div>
              <CodeBlock code={selectedEntry.message} maxHeight="400px" />
            </section>
          </div>
        ) : null}
      </Modal>
      <ConfirmDialog
        open={confirmClearOpen}
        title="清空日志"
        description="系统日志清空后无法恢复。工具执行记录仍保存在各自的会话里。"
        confirmLabel="清空"
        tone="danger"
        onConfirm={async () => {
          setConfirmClearOpen(false);
          await clearLogs();
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
      </>}
    </PageShell>
  );
}
