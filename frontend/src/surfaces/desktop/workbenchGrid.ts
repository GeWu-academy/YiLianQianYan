import type { Card, CardKind, DesktopPage, Entry, Layout, MediaKind, Snapshot } from "./desktopWorkbenchApi";

export const MAX_COLUMNS = 48;
export const MAX_CARD_WIDTH = 6;
export const MAX_CARDS_PER_PAGE = 256;
export const MAX_ROWS = 256;
// Stored layouts may exceed the visible desktop. Keep their logical bounds
// separate so old pages remain accessible without rewriting any positions.
export const DESKTOP_COLUMNS = 22;
export const DESKTOP_ROWS = 11;

export function isMediaCard(kind:CardKind):kind is MediaKind {
  return kind==="game_shelf"||kind==="photo_wall"||kind==="music_visualizer";
}
export const mediaOwnerId=(card:Card)=>"widget:"+card.id;
export const maxCardWidth=(kind:CardKind)=>isMediaCard(kind)?12:MAX_CARD_WIDTH;
export function mediaSizeIssue(card:Card,columns:number){
  if(!isMediaCard(card.kind))return "";
  const height=card.kind==="music_visualizer"?3:4;
  const width=Math.min(columns,5);
  return card.w<width||card.h<height?`${widgets[card.kind].name}至少需要 ${width} × ${height} 格`:"";
}

export function desktopTracks(width: number, height: number, requestedGap: number, compact = false) {
  const pitch = Math.min(width / DESKTOP_COLUMNS, height / DESKTOP_ROWS);
  // In a tiny preview, project existing cards rather than reducing controls
  // to unusable sizes. This never changes the 22 × 11 saved icon arrangement.
  if (pitch < 34) {
    const cell = compact ? 62 : 72;
    const columns = Math.max(1, Math.min(DESKTOP_COLUMNS, Math.floor((width + requestedGap) / (cell + requestedGap))));
    return {cell, gap: requestedGap, columns, preview:true};
  }
  const gap = Math.min(requestedGap, Math.floor(pitch - 28));
  const side = Math.min((width + gap) / DESKTOP_COLUMNS, (height + gap) / DESKTOP_ROWS) - gap;
  // Round down to the WebView layout unit to keep the last edge inside the work area.
  return {cell: Math.floor(side * 64) / 64, gap, columns: DESKTOP_COLUMNS, preview:false};
}

export const widgets: Record<CardKind, { name: string; w: number; h: number }> = {
  workspace: { name: "空间", w: 3, h: 2 },
  conversation: { name: "继续对话", w: 3, h: 2 },
  approval: { name: "待确认任务", w: 3, h: 2 },
  agenda: { name: "待办清单", w: 5, h: 5 },
  clock: { name: "时钟", w: 2, h: 2 },
  application: { name: "应用图标", w: 1, h: 1 },
  game: { name: "游戏封面", w: 1, h: 2 },
  folder: { name: "收纳格", w: 2, h: 2 },
  grid: { name: "快捷格子", w: 2, h: 2 },
  game_shelf: {name:"游戏架",w:8,h:5},
  photo_wall: {name:"照片墙",w:6,h:5},
  music_visualizer: {name:"音乐可视化",w:6,h:4},
};

/** Place only the untouched database seed at the right edge of the current screen grid. */
export function initialDesktopLayout(layout: Layout, revision: number, columns: number): Layout {
  if (revision !== 0 || layout.version !== 1 || layout.pages.length !== 1) return layout;
  const [page] = layout.pages;
  if (page.id !== "daily" || page.name !== "日常" || page.groups.length || page.monitor_id || page.cover_id ||
      page.density === "compact" || page.cards.length !== 2) return layout;
  const [clock, pending] = page.cards;
  if (clock.id !== "clock" || clock.kind !== "clock" || clock.x !== 0 || clock.w !== 2 ||
      pending.id !== "pending" || pending.kind !== "approval" || pending.x !== 2 || pending.w !== 4 ||
      page.cards.some(card => card.y !== 0 || card.h !== 2 || card.resource_id || card.group_id || card.cover_id)) return layout;

  const wrap = columns < clock.w + pending.w;
  const clockWidth = Math.min(clock.w, columns);
  const pendingWidth = Math.min(pending.w, columns);
  const cards = [
    { ...clock, w: clockWidth, x: columns - clockWidth },
    { ...pending, w: pendingWidth, x: columns - pendingWidth - (wrap ? 0 : clockWidth), y: wrap ? clock.h : 0 },
  ];
  return { ...layout, pages: [{ ...page, cards }] };
}

export function isShortcut(kind: CardKind): kind is "application" | "game" {
  return kind === "application" || kind === "game";
}

export function idleDefaultInbox(card: Card, snapshot: Snapshot) {
  return card.id === "pending" && card.kind === "approval" && !card.resource_id && !snapshot.catalog.approvals.length;
}

type Cell = Pick<Card, "x" | "y">;
export type PlacementAnchor = Cell & { firstRow?: number; endRow?: number };

export function createGridCard(page: DesktopPage, item: CardKind | "dock" | "grid_small" | "grid_medium" | "grid_large",
  columns: number, at?: PlacementAnchor, bottom?: PlacementAnchor): Card | null {
  if (page.cards.length >= MAX_CARDS_PER_PAGE) return null;
  const kind = item === "dock" || item === "grid_small" || item === "grid_medium" || item === "grid_large" ? "grid" : item;
  const size = item === "grid_small" ? 2 : item === "grid_medium" ? 3 : item === "grid_large" ? 4 : undefined;
  const card: Card = {
    id: crypto.randomUUID(), kind, x:0, y:0,
    w: size ?? Math.min(columns, widgets[kind].w), h: size ?? widgets[kind].h,
  };
  if (item === "dock") {
    card.w = 5;
    card.h = 1;
    card.display = { compact:true };
  }
  const origin = at ?? (bottom && { ...bottom, x: Math.max(0, Math.floor((columns - card.w) / 2)) });
  const place = firstScreenVacancy(page, card, columns, origin, Math.max(columns, card.w));
  return place ? { ...card, ...place } : null;
}
type Rect = Pick<Card, "x" | "y" | "w" | "h">;

function overlaps(a: Rect, b: Rect) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function placementError(page: DesktopPage, card: Card, position: Cell, columns = MAX_COLUMNS) {
  const target = { ...card, ...position };
  if (target.x < 0 || target.y < 0 || target.x + target.w > columns || target.y + target.h > MAX_ROWS) {
    return "已到布局边界";
  }
  const blocked = page.cards.some(
    (other) => other.id !== card.id && (other.group_id ?? null) === (card.group_id ?? null) && overlaps(other, target),
  );
  return blocked ? "这个位置已有卡片" : "";
}

function sameGroup(a: Card, b: Card) {
  return (a.group_id ?? null) === (b.group_id ?? null);
}

export function swapShortcutCells(page: DesktopPage, source: Card, to: Cell, columns: number,
  shown = projectCards(page.cards.filter(card => sameGroup(card, source)), columns)): DesktopPage | undefined {
  if (!isShortcut(source.kind) || source.w !== 1 || source.h !== 1) return;
  const from = shown.find(card => card.id === source.id);
  const target = shown.find(card => card.x === to.x && card.y === to.y);
  if (!from || !target || from === target || !isShortcut(target.kind)) return;
  const saved = page.cards.find(card => card.id === target.id);
  if (saved?.w !== 1 || saved.h !== 1) return;
  const next = { ...page, cards: page.cards.map(card =>
    card.id === source.id ? { ...card, x: target.x, y: target.y } :
    card.id === target.id ? { ...card, x: from.x, y: from.y } : card) };
  if (!next.cards.some(c => (c.id === source.id || c.id === target.id) && placementError(next, c, c))) return next;
}

function findVacancy(blockers: Card[], card: Card, columns: number, rows: number, near?: Cell, firstRow = 0): Cell | null {
  const right = columns - card.w;
  const bottom = rows - card.h;
  if (right < 0 || bottom < firstRow) return null;
  const cells = new Uint8Array(columns * rows);
  for (const other of blockers) {
    const endX = Math.min(columns, other.x + other.w);
    if (other.id === card.id || endX <= other.x) continue;
    for (let y = other.y; y < Math.min(rows, other.y + other.h); y++) {
      cells.fill(1, y * columns + other.x, y * columns + endX);
    }
  }
  function available(x: number, y: number) {
    for (let row = y; row < y + card.h; row++) {
      const start = row * columns + x;
      if (cells.subarray(start, start + card.w).includes(1)) return false;
    }
    return true;
  }
  if (near && Number.isInteger(near.x) && Number.isInteger(near.y)) {
    const x = Math.max(0, Math.min(near.x, right));
    const y = Math.max(firstRow, Math.min(near.y, bottom));
    const maxHorizontal = Math.max(x, right - x);
    const maxVertical = Math.max(y - firstRow, bottom - y);
    for (let distance = 0; distance <= maxHorizontal + maxVertical; distance++) {
      for (let vertical = Math.max(0, distance - maxHorizontal); vertical <= Math.min(distance, maxVertical); vertical++) {
        const horizontal = distance - vertical;
        const rows = vertical ? [y - vertical, y + vertical] : [y];
        const columnsAtDistance = horizontal ? [x - horizontal, x + horizontal] : [x];
        for (const row of rows) {
          if (row < firstRow || row > bottom) continue;
          for (const column of columnsAtDistance) {
            if (column < 0 || column > right) continue;
            if (available(column, row)) return { x: column, y: row };
          }
        }
      }
    }
    return null;
  }
  for (let y = firstRow; y <= bottom; y++) {
    for (let x = 0; x <= right; x++) {
      if (available(x, y)) return { x, y };
    }
  }
  return null;
}

export function firstVacancy(page: DesktopPage, card: Card, columns: number, near?: Cell): Cell | null {
  return findVacancy(page.cards.filter(other => sameGroup(other, card)), card, columns, MAX_ROWS, near);
}

/** Reserve saved positions that fit, then find the nearest visible space for each remaining card. */
export function projectCards(cards: Card[], columns: number): Card[] {
  const placed = cards.filter((card) => card.x + card.w <= columns);
  if (placed.length === cards.length) return cards;
  const projected = new Map(placed.map(card => [card.id, card]));
  let bottom = Math.max(0, ...placed.map(card => card.y + card.h));
  const outlying = cards.filter(card => !projected.has(card.id)).sort((a, b) =>
    Number(b.x === 0) - Number(a.x === 0) || a.y - b.y || a.x - b.x,
  );
  for (const card of outlying) {
    const w = Math.min(columns, card.w);
    const x = Math.min(card.x, columns - w);
    const item = { ...card, w, x };
    const at = findVacancy(placed, item, columns, Math.max(MAX_ROWS, bottom), item) ?? { x, y: bottom };
    const visible = { ...item, ...at };
    bottom = Math.max(bottom, visible.y + visible.h);
    placed.push(visible);
    projected.set(visible.id, visible);
  }
  return cards.map(card => projected.get(card.id)!);
}

export function firstScreenVacancy(page: DesktopPage, card: Card, columns: number, near?: PlacementAnchor, logicalColumns = columns): Cell | null {
  const stored = page.cards.filter(other => sameGroup(other, card));
  const blockers = [...stored, ...projectCards(stored, columns)];
  if (near?.firstRow !== undefined && near.endRow !== undefined) {
    const visible = findVacancy(blockers, card, logicalColumns, Math.min(MAX_ROWS, near.endRow), near, near.firstRow);
    if (visible) return visible;
  }
  return findVacancy(blockers, card, logicalColumns, MAX_ROWS, near);
}

export function commitScreenPlacement(page: DesktopPage, card: Card, columns: number, preserveWidth = false): DesktopPage | null {
  const old = page.cards.find(other => other.id === card.id);
  if (!old) return null;
  const stored = page.cards.filter(other => sameGroup(other, card));
  const visible = projectCards(stored, columns);
  if (placementError({ ...page, cards: visible }, card, card, columns)) return null;

  // A displayed empty cell can intersect an off-screen saved rectangle. Keep
  // that card at its displayed position so the new drop matches the preview.
  const changes = new Map([[card.id, { ...card, w: preserveWidth ? old.w : card.w }]]);
  const shownById = new Map(visible.map(other => [other.id, other]));
  for (const changed of changes.values()) {
    for (const other of stored) {
      if (changes.has(other.id) || !overlaps(changed, other)) continue;
      const shown = shownById.get(other.id)!;
      changes.set(other.id, { ...other, x: shown.x, y: shown.y });
    }
  }
  const next = { ...page, cards: page.cards.map(other => changes.get(other.id) ?? other) };
  if ([...changes.values()].some(changed =>
    (changed.kind==="grid" && (changed.shortcuts?.length ?? 0) > changed.w * changed.h) || placementError(next, changed, changed))) return null;
  return next;
}

export function pageOnMonitor(pages: DesktopPage[], monitorId: string | null, available: string[]): DesktopPage[] {
  // A disconnected screen's pages remain reachable without changing their binding.
  return pages.filter((page) => !page.monitor_id || page.monitor_id === monitorId || !available.includes(page.monitor_id));
}

export function updatePage(layout: Layout, id: string, fn: (page: DesktopPage) => DesktopPage): Layout {
  return { ...layout, pages: layout.pages.map((page) => (page.id === id ? fn(page) : page)) };
}

export function upsertCard(page: DesktopPage, card: Card): DesktopPage {
  return {
    ...page,
    cards: page.cards.some((c) => c.id === card.id) ? page.cards.map((c) => (c.id === card.id ? card : c)) : [...page.cards, card],
  };
}

export function choices(kind: CardKind, snapshot: Snapshot): Entry[] {
  switch (kind) {
    case "folder":
      return snapshot.catalog.folders ?? [];
    case "workspace":
      return snapshot.catalog.workspaces;
    case "conversation":
      return snapshot.catalog.conversations;
    case "approval":
      return snapshot.catalog.approvals;
    case "application":
    case "game":
      return snapshot.catalog.shortcuts ?? [];
    case "agenda":
    case "clock":
    case "grid":
    case "game_shelf":
    case "music_visualizer":
    case "photo_wall":
      return [];
  }
}

export function describeCard(card: Card, snapshot: Snapshot) {
  if (card.kind === "folder" && card.new_folder_name) return {title:card.new_folder_name,status:"新收纳格",target:undefined};
  if (card.kind === "grid") return { title: card.id.startsWith("collection-")?"应用容器":"快捷格子", status: "", target: undefined };
  if (isMediaCard(card.kind)) return {title:widgets[card.kind].name,status:"",target:undefined};
  if (card.kind === "agenda") return {title:"待办清单",status:"同步今日计划",target:undefined};
  if (card.kind === "clock") return { title: "当地时间", status: "", target: undefined };
  const entries = choices(card.kind, snapshot);
  if (card.kind === "approval" && !card.resource_id) {
    return {
      title: entries.length ? `${entries.length} 项待确认任务` : "当前没有待确认任务",
      status: entries.length ? "查看待确认列表" : "审批已同步",
      target: undefined,
    };
  }
  const target = entries.find((entry) => entry.id === card.resource_id);
  if (!target && card.kind === "approval") {
    const settled = snapshot.catalog.settled_approvals?.find((entry) => entry.id === card.resource_id);
    if (settled) {
      const terminal: Record<string, string> = { approved: "已同意", rejected: "已拒绝", expired: "已过期", cancelled: "已取消" };
      return { title: settled.title, status: terminal[settled.status] ?? "审批已结束", target: undefined };
    }
  }
  if (!target)
    return {
      title: card.resource_id ? (card.kind === "approval" ? "审批已结束或不可用" : "原对象不可用") : widgets[card.kind].name,
      status: card.resource_id ? "可在编辑布局中重新选择" : "编辑时右键设置内容",
      target: undefined,
    };
  if (isShortcut(card.kind) || card.kind === "folder") return { title: target.title, status: target.status, target };
  const labels: Record<string, string> = {
    active: "打开空间",
    archived: "已归档",
    pending: "等待确认",
    running: "正在执行",
    waiting_input: "等待输入",
    waiting_approval: "等待确认",
    completed: "已完成",
    failed: "任务未完成",
    cancelled: "已取消",
    idle: "打开对话",
    interrupted: "已中断",
  };
  return { title: target.title, status: labels[target.status] ?? (card.kind === "conversation" ? "打开对话" : "查看详情"), target };
}
