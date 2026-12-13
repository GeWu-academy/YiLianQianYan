
import { useMemo, useState } from "react";
import { Button, Input, Modal } from "../../components/ui";
import type { Card, DesktopPage, Entry } from "./desktopWorkbenchApi";
import ShortcutOptions from "./ShortcutOptions";
import { firstScreenVacancy, MAX_CARDS_PER_PAGE, widgets, type PlacementAnchor } from "./workbenchGrid";

export function placeShortcuts(page: DesktopPage, kind: "application" | "game", ids: string[], columns: number, groupId: string, at?: PlacementAnchor) {
  const cards = [...page.cards];
  const { w, h } = widgets[kind];
  for (const resource_id of ids) {
    const card: Card = { id: crypto.randomUUID(), kind, resource_id, group_id: groupId || null, x: 0, y: 0, w, h };
    const cell = firstScreenVacancy({ ...page, cards }, card, columns, groupId ? undefined : at);
    if (!cell) return null;
    cards.push({ ...card, ...cell });
  }
  return cards;
}

export default function WorkbenchShortcutPicker({ scope, page, entries, columns, at, pending, saveError, onSave, onClose, onReload, error }: {
  scope: string;
  page: DesktopPage;
  entries?: Entry[];
  columns: number;
  at?: PlacementAnchor;
  pending?: boolean;
  saveError?: string;
  onSave: (cards: Card[]) => void;
  onClose: () => void;
  onReload: () => void;
  error: string;
}) {
  const [kind, setKind] = useState<"application" | "game">("application");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [placementError, setPlacementError] = useState("");
  const already = useMemo(() => new Set(page.cards.filter(card => card.kind === kind).map(card => card.resource_id)), [page.cards, kind]);
  const filtered = entries?.filter(entry => entry.title.toLowerCase().includes(query.trim().toLowerCase()));

  function submit() {
    const cards = placeShortcuts(page, kind, selected, columns, group, at);
    if (!cards || cards.length > MAX_CARDS_PER_PAGE) {
      setPlacementError("本页空间不足，请减少选择的快捷方式或新建一页。");
      return;
    }
    onSave(cards);
  }

  return <Modal open layout="editor" title="添加快捷方式" onClose={pending ? () => {} : onClose} footer={<>
    <Button variant="secondary" disabled={pending} onClick={onClose}>取消</Button>
    <Button disabled={pending || !selected.length} onClick={submit}>{selected.length ? `添加 ${selected.length} 个` : "添加"}</Button>
  </>}>
    <div className="dw-fields">
      <div className="dw-field-pair">
        <label>显示方式<select value={kind} onChange={event => {
          const next = event.target.value === "game" ? "game" : "application";
          setKind(next);
          setSelected(ids => ids.filter(id => !page.cards.some(card => card.kind === next && card.resource_id === id)));
          setPlacementError("");
        }}><option value="application">应用图标</option><option value="game">游戏封面</option></select></label>
        <label>所属分组<select value={group} onChange={event => setGroup(event.target.value)}>
          <option value="">页面根目录</option>{page.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </div>
      {kind === "game" && <p className="dw-hint">1 × 2 竖版封面。优先读取本机 Steam 图库，也可在组件设置中选择图片。</p>}
      <Input label="搜索桌面与开始菜单快捷方式" value={query} onChange={event => setQuery(event.target.value)} />
      {error && <p role="alert">{error} <Button size="sm" variant="secondary" onClick={onReload}>重新读取</Button></p>}
      {filtered && <ShortcutOptions scope={scope} entries={filtered} selected={selected} already={already}
        onChange={ids => { setSelected(ids); setPlacementError(""); }}/>}
      {filtered?.length === 0 && <p>{query.trim() ? "没有匹配的快捷方式。" : "桌面和开始菜单中暂无快捷方式。"}</p>}
      {!entries && !error && <p role="status">正在读取快捷方式…</p>}
      {(placementError || saveError) && <p role="alert">{placementError || saveError}</p>}
    </div>
  </Modal>;
}
