import {monthOnly} from "./deskWidgets";
import { useId, useState } from "react";
import { Button, ConfirmDialog, Input, Modal } from "../../components/ui";
import type { Card, CardKind, DesktopPage, Group, Monitor, Snapshot } from "./desktopWorkbenchApi";
import { choices, firstScreenVacancy, isMediaCard, MAX_CARDS_PER_PAGE, maxCardWidth, mediaSizeIssue, placementError, widgets, type PlacementAnchor } from "./workbenchGrid";
import { planPageTransfer } from "./workbenchDraft";
import ShortcutArtwork from "./ShortcutArtwork";

export function ApprovalList({snapshot, disabled, onClose, onOpen, error}: {
  snapshot: Snapshot;
  disabled: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  error: string;
}) {
  return <Modal open layout="viewer" title="待确认任务" onClose={onClose}>
    <div className="dw-library-list">
      {snapshot.catalog.approvals.length === 0 && <p>当前没有待确认任务</p>}
      {snapshot.catalog.approvals.map(item =>
        <button key={item.id} disabled={disabled} onClick={() => onOpen(item.id)}>
          <strong>{item.title}</strong><span>打开审批详情</span>
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>;
}

export function DiscardLayoutDialog({ close, onCancel, onDiscard }: {
  close: boolean;
  onCancel: () => void;
  onDiscard: (close: boolean) => Promise<void>;
}) {
  return <ConfirmDialog open title="放弃未保存的布局？" description="本次调整仍在草稿中。"
    confirmLabel={close ? "放弃并关闭" : "放弃修改"} cancelLabel="继续编辑"
    onCancel={onCancel} onConfirm={() => onDiscard(close)}/>;
}

interface CardProps {
  page: DesktopPage;
  pages: DesktopPage[];
  existing?: Card;
  initialKind?: CardKind;
  at?: PlacementAnchor;
  pending?: boolean;
  saveError?: string;
  snapshot: Snapshot;
  columns: number;
  onSave: (card: Card, destinationId: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}

function singleBinding(kind: CardKind, snapshot: Snapshot) {
  if (kind !== "workspace" && kind !== "conversation") return "";
  const pool = choices(kind, snapshot);
  return pool.length === 1 && pool[0].status !== "archived" ? pool[0].id : "";
}

export function WorkbenchCardDialog({ page, pages, existing, initialKind, at, pending, saveError, snapshot, columns, onSave, onRemove, onClose }: CardProps) {
  const defaultKind = existing?.kind ?? initialKind ?? (snapshot.catalog.workspaces.length ? "workspace" : "clock");
  const form = useId();
  const [kind, setKind] = useState<CardKind>(defaultKind);
  const [resource, setResource] = useState(() => existing?.resource_id ?? singleBinding(defaultKind, snapshot));
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(existing?.group_id ?? "");
  const [destinationId, setDestinationId] = useState(page.id);
  const [cover, setCover] = useState(existing?.cover_id ?? "");
  const [width, setWidth] = useState(existing?.w ?? Math.min(columns, widgets[defaultKind].w));
  const [height, setHeight] = useState(existing?.h ?? widgets[defaultKind].h);
  const [folderName, setFolderName] = useState(existing?.new_folder_name ?? "");
  const [error, setError] = useState("");
  const options = choices(kind, snapshot);
  const term = query.trim().toLocaleLowerCase();
  const matches = term ? options.filter(option => option.title.toLocaleLowerCase().includes(term)) : options;
  const selection = options.find(option => option.id === resource);
  const showSearch = options.length > 6;
  const pairHeading = existing && pages.length > 1 && !initialKind;
  const needsBinding = ["workspace", "conversation", "application", "game", "folder"].includes(kind)
    && !resource && !(kind === "folder" && folderName.trim());
  const oldMissing = resource && !options.some((item) => item.id === resource);
  const moving = destinationId !== page.id;
  const widthLimit = Math.min(columns, maxCardWidth(kind));
  const widths = Array.from({ length: widthLimit }, (_, index) => index + 1);
  if (width > widthLimit) widths.push(width);
  function submit() {
    if (pending || needsBinding) return;
    const destination = pages.find(item => item.id === destinationId);
    if (!destination) { setError("找不到这一页，请重新选择。"); return; }
    if ((!existing || moving) && destination.cards.length >= MAX_CARDS_PER_PAGE) {
      setError("这一页已经放满了，请换一页。");
      return;
    }
    const card: Card = {
      ...existing,
      id: existing?.id ?? crypto.randomUUID(),
      kind,
      resource_id: resource || null,
      group_id: moving ? null : group || null,
      cover_id: (kind === "game" || kind === "folder") && cover ? cover : null,
      new_folder_name: kind === "folder" && !resource && folderName.trim() ? folderName.trim() : undefined,
      x: existing?.x ?? 0,
      y: existing?.y ?? 0,
      w: width,
      h: height,
    };
    if(monthOnly(card)&&(width<3||height<4)){setError("月历至少需要 3 × 4 格");return;}
    const sizeIssue=mediaSizeIssue(card,columns);
    if(sizeIssue){setError(sizeIssue);return;}
    const position = moving
      ? planPageTransfer(destination, card, columns)
      : !existing || group !== (existing.group_id ?? "")
      ? firstScreenVacancy(page, card, columns, group ? undefined : at)
      : { x: card.x, y: card.y };
    if (!position) {
      setError(moving ? "这一页没有足够的空位，请换一页。" : "这里没有足够的空位。");
      return;
    }
    const issue = placementError(destination, card, position);
    if (issue) {
      setError(issue);
      return;
    }
    onSave({ ...card, ...position }, destination.id);
  }
  return (
    <Modal layout="editor"
      open
      title={existing ? "卡片设置" : initialKind ? `添加${widgets[initialKind].name}到「${page.name}」` : "添加卡片"}
      onClose={pending ? ()=>{} : onClose}
      footer={
        <>
          {existing && (
            <Button className="mr-auto" variant="ghost" size="sm" onClick={() => onRemove(existing.id)}>
              移除卡片
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form={form} disabled={pending || needsBinding}>
            {moving ? "移过去" : existing ? "确定" : "添加"}
          </Button>
        </>
      }
    >
      <form id={form} className="dw-fields dw-card-form" onSubmit={event => {event.preventDefault();submit();}} onChange={()=>setError("")}>
        {existing && pages.length > 1 && <label className={pairHeading ? "dw-paired-field" : undefined}>
          放到哪一页
          <select value={destinationId} onChange={event=>{setDestinationId(event.target.value);setError("");}}>
            {pages.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        {!initialKind && <label className={pairHeading ? "dw-paired-field" : undefined}>
          组件类型
          <select
            value={kind}
            disabled={!!existing}
            onChange={(e) => {
              const next = e.target.value as CardKind;
              setKind(next);
              setResource(singleBinding(next, snapshot));
              setQuery("");
              setCover("");
              setFolderName("");
              setWidth(Math.min(columns, widgets[next].w));
              setHeight(widgets[next].h);
              setError("");
            }}
          >
            {Object.entries(widgets).map(([value, item]) => (
              <option key={value} value={value}>
                {item.name}
              </option>
            ))}
          </select>
        </label>}
        {existing&&isMediaCard(kind)&&<p className="dw-hint">移除并保存后会清除该组件的本地副本，原文件保留。</p>}
        {showSearch && <div className="dw-paired-field"><Input label={kind === "game" || kind === "application" ? "搜索快捷方式" : `搜索${widgets[kind].name}`} value={query}
          placeholder="输入名称筛选" autoComplete="off" onChange={event=>setQuery(event.target.value)}
          onKeyDown={event=>{
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (matches.length === 1) { setResource(matches[0].id); setQuery(""); }
          }}/></div>}
        {!isMediaCard(kind) && kind !== "clock" && kind !== "agenda" && kind !== "grid" && (
          <label className={showSearch ? "dw-paired-field" : undefined}>
            {initialKind === "workspace" ? "选择空间" : initialKind === "conversation" ? "选择对话" : initialKind === "folder" ? "选用已有收纳格" : kind === "approval" ? "审批范围" : "绑定对象"}
            <select value={resource} onChange={(e) => {setResource(e.target.value);setQuery("");}}>
              <option value="">{kind === "approval" ? "全部待确认任务" : kind === "folder" ? "新建收纳格" : "请选择"}</option>
              {oldMissing && <option value={resource}>{kind === "folder" && folderName ? folderName : "原对象不可用"}</option>}
              {selection && !matches.includes(selection) && <option value={selection.id}>已选 · {selection.title}</option>}
              {matches.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                  {item.status === "archived" ? "（已归档）" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {term && !matches.length && <p className="dw-hint" role="status">没有匹配的内容，请换个名称。</p>}
        {!options.length && (kind === "workspace" || kind === "conversation") && <p className="dw-hint">
          {kind === "workspace" ? "在主窗口创建空间后，就可以把它放到这一页。" : "在主窗口开始一段对话后，就可以从这一页继续聊天。"}
        </p>}
        {(kind === "game" || kind === "folder") && <label>
          {kind === "game" ? "游戏封面" : "格子封面"}<select value={cover} onChange={event => setCover(event.target.value)}>
            <option value="">{kind === "folder" ? "使用文件夹图标" : "自动读取 Steam 封面，找不到时显示图标"}</option>
            {cover && !snapshot.catalog.covers.some(item => item.id === cover) && <option value={cover}>原封面不可用</option>}
            {snapshot.catalog.covers.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>}
        {kind === "game" && (resource || cover) && <div className="dw-poster-preview">
          <span><ShortcutArtwork card={{id:"preview",kind,resource_id:resource,cover_id:cover,x:0,y:0,w:1,h:2}} snapshot={snapshot}/></span>
          <div><strong>{selection?.title ?? "游戏封面"}</strong>
            <p className="dw-hint">竖版封面推荐使用 1 × 2 格</p>
            {(width !== 1 || height !== 2) && <Button size="sm" variant="secondary" onClick={()=>{setWidth(1);setHeight(2);}}>改为 1 × 2</Button>}
          </div>
        </div>}
        {kind === "folder" && !resource && <Input label="新格子名称" value={folderName}
          placeholder="例如，常用工具" maxLength={100} disabled={pending} onChange={event=>setFolderName(event.target.value)}/>}
        <details className="dw-page-options"><summary>大小和分组</summary>
        {!moving && <label>
          所属分组
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">页面根目录</option>
            {page.groups.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>}
        <div className="dw-field-pair">
          <label>
            宽度
            <select value={width} onChange={(e) => setWidth(Number(e.target.value))}>
              {widths.map((n) => (
                <option key={n} value={n}>
                  {n} 格
                </option>
              ))}
            </select>
          </label>
          <label>
            高度
            <select value={height} onChange={(e) => setHeight(Number(e.target.value))}>
              {Array.from(new Set([1, 2, 3, 4, height,...(isMediaCard(kind)?[5,6,7,8,9,10,11]:[])]))
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n} 格
                  </option>
                ))}
            </select>
          </label>
        </div>
        </details>
        {(error || saveError) && <p role="alert">{error || saveError}</p>}
      </form>
    </Modal>
  );
}

interface PageProps {
  existing?: DesktopPage;
  pending?: boolean;
  saveError?: string;
  snapshot: Snapshot;
  monitors: Monitor[];
  canRemove: boolean;
  onSave: (page: DesktopPage) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function WorkbenchPageDialog({ existing, pending, saveError, snapshot, monitors, canRemove, onSave, onRemove, onClose }: PageProps) {
  const [name, setName] = useState(existing?.name ?? "");
  const [monitor, setMonitor] = useState(existing?.monitor_id ?? "");
  const [cover, setCover] = useState(existing?.cover_id ?? "");
  const [density, setDensity] = useState<"comfortable" | "compact">(existing?.density ?? "comfortable");
  function submit() {
    if (pending || !name.trim()) return;
    onSave({
      id: existing?.id ?? crypto.randomUUID(),
      name: name.trim(),
      monitor_id: monitor || null,
      cover_id: cover || null,
      density,
      cards: existing?.cards ?? [],
      groups: existing?.groups ?? [],
    });
  }
  return (
    <Modal layout="editor"
      open
      title={existing ? "页面设置" : "添加页面"}
      onClose={pending ? () => {} : onClose}
      footer={
        <>
          {existing && canRemove && (
            <Button variant="ghost" size="sm" className="mr-auto" onClick={onRemove}>
              移除页面
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button onClick={submit} disabled={pending || !name.trim()}>
            {pending ? "正在保存…" : existing ? "确定" : "添加"}
          </Button>
        </>
      }
    >
      <div className="dw-fields">
        <Input
          label="页面名称"
          disabled={pending}
          maxLength={64}
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
        <details className="dw-page-options"><summary>更多设置</summary>
        <label>
          放在哪块屏幕
          <select disabled={pending} value={monitor} onChange={(e) => setMonitor(e.target.value)}>
            <option value="">所有显示器</option>
            {monitor && !monitors.some((m) => m.id === monitor) && <option value={monitor}>原显示器暂未连接</option>}
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          卡片密度
          <select disabled={pending} value={density} onChange={(e) => setDensity(e.target.value as typeof density)}>
            <option value="comfortable">舒展</option>
            <option value="compact">紧凑</option>
          </select>
        </label>
        <label>
          封面
          <select disabled={pending} value={cover} onChange={(e) => setCover(e.target.value)}>
            <option value="">使用主题背景</option>
            {cover && !snapshot.catalog.covers.some((item) => item.id === cover) && <option value={cover}>原封面不可用</option>}
            {snapshot.catalog.covers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
        </details>
        {saveError && <p role="alert">{saveError}</p>}
      </div>
    </Modal>
  );
}

export function WorkbenchGroupDialog({
  existing,
  hasCards,
  onSave,
  onRemove,
  onClose,
}: {
  existing?: Group;
  hasCards: boolean;
  onSave: (group: Group) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(existing?.name ?? "");
  function submit() {
    if (name.trim()) onSave({ id: existing?.id ?? crypto.randomUUID(), name: name.trim() });
  }
  return (
    <Modal layout="editor"
      open
      title={existing ? "分组设置" : "新建分组"}
      onClose={onClose}
      footer={
        <>
          {existing && (
            <Button
              variant="ghost"
              className="mr-auto"
              disabled={hasCards}
              title={hasCards ? "请先移动分组中的卡片" : undefined}
              onClick={onRemove}
            >
              移除空分组
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button disabled={!name.trim()} onClick={submit}>
            确定
          </Button>
        </>
      }
    >
      <Input
        label="分组名称"
        autoFocus
        maxLength={64}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
        }}
      />
    </Modal>
  );
}
