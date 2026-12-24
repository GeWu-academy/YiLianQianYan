import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bot, Brain, ChevronDown, Cpu, MessagesSquare, Search, SlidersHorizontal, Terminal } from "lucide-react";
import { getChatModelReadiness, listCliProviders, type CliProvider } from "../../api/providerConnection";
import { listLlmModels } from "../../api/system";
import { listAgents, type AgentDefinition } from "../../api/tasks";
import type { LlmModel } from "../../types";
import { availableThinkingModes, thinkingLevels, type ThinkingMode } from "./chatRequestOptions";
import { ComposerOption } from "./ComposerOption";
import { ComposerPopover } from "./ComposerPopover";

interface Props {
  conversationId?: string | null;
  modelId: string;
  agentId?: string;
  thinking: ThinkingMode;
  disabled: boolean;
  onModel: (id: string) => void;
  onAgent?: (id: string) => void;
  onThinking: (mode: ThinkingMode) => void;
  automatic?: boolean;
  setAutomatic?: (active: boolean) => void;
  setSupported?: (modes: ThinkingMode[]) => void;
}

type Readiness = Awaited<ReturnType<typeof getChatModelReadiness>>;

export function ComposerModelControls({ conversationId, modelId, agentId, thinking, disabled, onModel, onAgent, onThinking, automatic, setAutomatic, setSupported }: Props) {
  const [models, setModels] = useState<LlmModel[]>([]);
  const [cliProviders, setCliProviders] = useState<CliProvider[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [modelListState, setModelListState] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [readiness, setReadiness] = useState<{ conversationId: Props["conversationId"]; result: Readiness }>();
  useEffect(() => {
    let active = true;
    void getChatModelReadiness(conversationId ?? null).then(result => {
      if (active) setReadiness({ conversationId, result });
    });
    return () => { active = false; };
  }, [conversationId]);
  useEffect(() => {
    let active = true;
    void listLlmModels().then(rows => {
      if (!active) return;
      if (rows) setModels(rows.filter(model => model.api_format === "openai"));
      setModelListState(rows ? "ready" : "error");
    });
    void listCliProviders().then(rows => {
      if (active && rows) setCliProviders(rows);
    });
    return () => { active = false; };
  }, [revision]);
  useEffect(() => {
    if (!onAgent) return;
    let active = true;
    void listAgents().then(result => {
      if (active && result.ok) setAgents(result.data.filter(agent => agent.enabled));
    });
    return () => { active = false; };
  }, [onAgent]);

  const current = readiness?.conversationId === conversationId ? readiness?.result : undefined;
  const selected = models.find(model => model.id === modelId);
  const selectedCli = cliProviders.find(provider => provider.id === modelId);
  const selectedName = selectedCli?.label || selected?.label || selected?.model || (current?.available ? current.model : null) || "模型";
  const levels: ThinkingMode[] = selectedCli ? ["standard"] : selected ? availableThinkingModes(selected.provider, selected.model) :
    current?.thinking_modes?.length ? current.thinking_modes : current ? availableThinkingModes(current.provider, current.model) : ["standard"];
  const supported = levels.join(",");
  useEffect(() => { setSupported?.(supported.split(",") as ThinkingMode[]); }, [supported, setSupported]);
  const depthName = useId();
  const depthHint = useId();
  const auto = !!setAutomatic && !!automatic;
  const pageAware = (selected?.model ?? current?.model)==="deepseek-chat";
  const choices: (ThinkingMode | "auto")[] = setAutomatic ? ["auto", ...levels] : levels;
  const level = Math.max(0, levels.indexOf(thinking));
  const depth = thinkingLevels[levels[level]];
  const selectModel = (id: string) => {
    if (id === modelId) return;
    onModel(id);
    onThinking("standard");
  };

  return <ComposerPopover label="模型与思考设置" disabled={disabled} className="composer-model-trigger"
    trigger={<><SlidersHorizontal size={15} /><span className="composer-model-label">{selectedName}{level > 0 ? ` · ${depth.label}` : ""}</span><ChevronDown size={11} /></>}>
    {() => <div className="composer-model-options">
      <ModelList {...{models, cliProviders, current, modelId, disabled, selectModel, modelListState}} retry={() => {
        setModelListState("loading");
        setRevision(value => value + 1);
      }}/>
      {onAgent && !selectedCli && <label className="composer-model-agent">
        <span><Bot size={16} aria-hidden="true"/>智能体</span>
        <select aria-label="智能体" value={agentId ?? ""} disabled={disabled}
          onChange={event => onAgent(event.target.value)}>
          <option value="">自动选择</option>
          {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>}
      <section className="composer-depth">
        <div className="composer-depth-heading">
          <span><Brain size={16} aria-hidden="true"/>思考深度</span>
          {levels.length < 2
            ? <small>{selectedCli ? "由 CLI 管理" : current || selected ? "仅支持标准" : "正在获取能力"}</small>
            : auto && <small aria-live="polite">{pageAware?"预估":"本轮"} · {depth.label}</small>}
        </div>
        {levels.length > 1 && <>
          <div className="composer-depth-modes" role="radiogroup" aria-label="思考深度" aria-describedby={depthHint}>
            {choices.map(mode => {
              const checked = mode === (auto ? "auto" : levels[level]);
              return <label key={mode} data-checked={checked}>
                <input type="radio" name={depthName} checked={checked} value={mode} disabled={disabled}
                  tabIndex={checked ? 0 : -1}
                  onChange={() => {
                    setAutomatic?.(mode === "auto");
                    if (mode !== "auto") onThinking(mode);
                  }} />
                <span>{mode === "auto" ? "自动" : thinkingLevels[mode].label}</span>
              </label>;
            })}
          </div>
          <p id={depthHint} className="composer-depth-note">
            {auto ? (pageAware?"自动生成互动页时用标准档，为页面内容留出空间。":"按问题难度调整，深入思考会增加耗时和用量。") : depth.description}
          </p>
        </>}
      </section>
    </div>}
  </ComposerPopover>;
}

function ModelList({models, cliProviders, current, modelId, disabled, selectModel, modelListState, retry}: {
  models: LlmModel[];
  cliProviders: CliProvider[];
  current?: Readiness;
  modelId: string;
  disabled: boolean;
  selectModel: (id: string) => void;
  modelListState: "loading" | "ready" | "error";
  retry: () => void;
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<boolean>();
  const list = useRef<HTMLDivElement>(null);
  const unavailableId = useId();
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const match = (s: string) => s?.toLocaleLowerCase().includes(normalizedQuery);
  const matches = models.filter(model => [model.model, model.label, model.provider].some(match));
  const cli = cliProviders.filter(provider => match(provider.label));
  const ready = cli.filter(provider => provider.ready);
  const unavailable = cli.filter(provider => !provider.ready);
  const showUnavailable = expanded ?? (!!normalizedQuery && !ready.length && !matches.length);

  useLayoutEffect(() => {
    if (showUnavailable && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [showUnavailable]);

  useLayoutEffect(() => {
    const menu = list.current;
    if (!menu) return;
    if (normalizedQuery) {
      menu.scrollTop = 0;
      return;
    }
    const selected = menu.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (selected) {
      const item = selected.getBoundingClientRect();
      const bounds = menu.getBoundingClientRect();
      if (item.top < bounds.top) menu.scrollTop += item.top - bounds.top;
      else if (item.bottom > bounds.bottom) menu.scrollTop += item.bottom - bounds.bottom;
    }
  }, [modelId, normalizedQuery, models, cliProviders]);

  return <>
    <header className="composer-model-heading">
      <strong>对话模型</strong>
      {models.length + cliProviders.length > 6 && <label className="composer-model-search">
        <Search size={14} aria-hidden="true"/>
        <input type="search" aria-label="搜索对话模型" placeholder="搜索模型或供应商" value={query}
          onChange={event => { setQuery(event.currentTarget.value); setExpanded(undefined); }} />
      </label>}
    </header>
    <div className="composer-menu-options composer-model-list" role="group" aria-label="对话模型" ref={list}>
      {!normalizedQuery && <ComposerOption icon={MessagesSquare} label="当前会话模型"
        description={current?.model || "沿用当前会话设置"} selected={!modelId} disabled={disabled} onClick={() => selectModel("")} />}
      {matches.map(model => <ComposerOption key={model.id} icon={Cpu} label={model.label || model.model}
        description={model.label && model.label !== model.model ? model.model : model.provider}
        selected={modelId === model.id} disabled={disabled} onClick={() => selectModel(model.id)} />)}
      {ready.map(provider => <ComposerOption key={provider.id} icon={Terminal} label={provider.label}
        description="仅文本对话 · 沿用会话历史" selected={modelId === provider.id}
        disabled={disabled} onClick={() => selectModel(provider.id)} />)}
      {modelListState === "loading" && <p className="composer-menu-hint" role="status">正在读取模型…</p>}
      {modelListState === "error" && <p className="composer-menu-hint" role="alert">模型列表读取失败 <button type="button" className="underline" onClick={retry}>重试</button></p>}
      {modelListState === "ready" && matches.length + ready.length === 0 &&
        (!normalizedQuery || !unavailable.length) && <p className="composer-menu-hint" role="status">
          {normalizedQuery ? "没有匹配的模型" : "暂无已配置的对话模型"}
        </p>}
      {!!unavailable.length && <div className="composer-model-unavailable">
        <button type="button" aria-expanded={showUnavailable} aria-controls={unavailableId}
          onClick={() => setExpanded(!showUnavailable)}>
          <ChevronDown size={14} aria-hidden="true"/>未就绪的 CLI · {unavailable.length}
        </button>
        <div id={unavailableId} hidden={!showUnavailable}>
          <p>{unavailable.map(item => item.label).join("、")}</p>
          <p>请检查本机 CLI 配置和外部模型权限。</p>
        </div>
      </div>}
    </div>
  </>;
}
