import type { Card, DesktopPage, Layout } from "./desktopWorkbenchApi";
import type { Point } from "./WorkbenchMenu";
import { firstScreenVacancy, isShortcut, MAX_CARDS_PER_PAGE } from "./workbenchGrid";

export type IconOrigin = { pageId: string; cardId: string; fromGrid?: boolean };
export type DropIntoGrid = (pageId: string, gridId: string, shortcuts: string[], source?: IconOrigin, slot?: number) => boolean;

export function gridSlots(card: Card, capacity = card.w * card.h) {
  const slots = Array<string | undefined>(capacity).fill(undefined);
  const overflow: string[] = [];
  for (const id of card.shortcuts ?? []) {
    const at = card.shortcut_slots?.[id];
    if (at !== undefined && at >= 0 && at < capacity && !slots[at]) slots[at] = id;
    else overflow.push(id);
  }
  let next = 0;
  for (const id of overflow) {
    while (next < capacity && slots[next]) next++;
    if (next < capacity) slots[next++] = id;
  }
  return slots;
}

export function withGridSlots(card: Card, slots: ReturnType<typeof gridSlots>): Card {
  const entries = slots.flatMap((id, index) => id ? [[id, index] as const] : []);
  return { ...card, shortcuts: entries.map(([id]) => id), shortcut_slots: Object.fromEntries(entries) };
}

export function selectGridIcons(card: Card, ids: string[]): Card {
  const slots = gridSlots(card).map(id => id && ids.includes(id) ? id : undefined);
  for (const id of ids) if (!slots.includes(id)) slots[slots.indexOf(undefined)] = id;
  return withGridSlots(card, slots);
}

export function moveGridIcon(page: DesktopPage, origin: string, id: string, destination: string, slot: number): DesktopPage | null {
  const from = page.cards.find(c => c.kind === "grid" && c.id === origin);
  const to = page.cards.find(c => c.kind === "grid" && c.id === destination);
  if (!from || !to) return null;
  const moved = exchangeSlots(from, to, id, slot);
  if (!moved) return null;
  return { ...page, cards: page.cards.map(c => c === from ? moved.from : c === to ? moved.to : c) };
}

function exchangeSlots(from: Card, to: Card, id: string, slot: number) {
  if (slot < 0 || slot >= to.w * to.h) return null;
  const fromSlots = gridSlots(from);
  const before = fromSlots.indexOf(id);
  if (before < 0) return null;
  const toSlots = from === to ? fromSlots : gridSlots(to);
  const other = toSlots[slot];
  if (other === id || (from !== to && (toSlots.includes(id) || (other && fromSlots.includes(other))))) return null;
  fromSlots[before] = other;
  toSlots[slot] = id;
  return { from: withGridSlots(from, fromSlots), to: withGridSlots(to, toSlots) };
}

export function unpackGridIcon(page: DesktopPage, origin: string, id: string, columns: number, at: Point): DesktopPage | null {
  const result = unpackToPage({ version: 4, pages: [page] }, page.id, origin, id, page.id, columns, at);
  return result?.pages[0] ?? null;
}

export function unpackToPage(layout: Layout, sourceId: string, origin: string, id: string,
  pageId: string, columns: number, at: Point): Layout | null {
  const source = layout.pages.find(p => p.id === sourceId);
  const page = layout.pages.find(p => p.id === pageId);
  const from = source?.cards.find(c => c.id === origin && c.kind === "grid" && c.shortcuts?.includes(id));
  if (!from || !page || page.cards.length >= MAX_CARDS_PER_PAGE) return null;
  const shortcut: Card = {id:crypto.randomUUID(), kind:"application", resource_id:id, x:0, y:0, w:1, h:1};
  const place = firstScreenVacancy(page, shortcut, columns, at);
  if (!place) return null;
  const remainder = withGridSlots(from, gridSlots(from).map(item => item === id ? undefined : item));
  return { ...layout, pages: layout.pages.map(p => {
    if (p !== page && p !== source) return p;
    const cards = p.cards.map(c => c === from ? remainder : c);
    return { ...p, cards: p === page ? [...cards, { ...shortcut, ...place }] : cards };
  }) };
}

export function gridCollector(layout: Layout, save: (layout: Layout, pageId: string, sourceId?: string) => void,
  notice: (message: string) => void, editing: boolean): DropIntoGrid {
  return (pageId, gridId, shortcuts, source, slot) => {
    const next = collectShortcuts(layout, pageId, gridId, shortcuts, source, slot);
    if (!next) {
      notice("格子已满，或已包含这些快捷方式");
      return false;
    }
    save(next, pageId, source?.pageId);
    if (editing && !source?.fromGrid) notice("已收纳到格子，点完成保存");
    return true;
  };
}

export function collectShortcuts(layout: Layout, pageId: string, gridId: string, shortcuts: string[],
  source?: IconOrigin, slot?: number): Layout | null {
  const page = layout.pages.find(item => item.id === pageId);
  const target = page?.cards.find(item => item.id === gridId && item.kind === "grid");
  if (!page || !target) return null;
  if (source) {
    const origin = layout.pages.find(item => item.id === source.pageId)?.cards.find(item => item.id === source.cardId);
    if (source.fromGrid) {
      if (origin?.kind !== "grid" || shortcuts.length !== 1 || slot === undefined) return null;
      const moved = exchangeSlots(origin, target, shortcuts[0], slot);
      if (!moved) return null;
      return { ...layout, pages: layout.pages.map(p =>
        p.id === source.pageId || p.id === pageId
          ? { ...p, cards: p.cards.map(c => c === origin ? moved.from : c === target ? moved.to : c) } : p) };
    }
    if (!origin || !isShortcut(origin.kind) || shortcuts.length !== 1 || origin.resource_id !== shortcuts[0]) return null;
  }
  const slots = gridSlots(target);
  const ids = [...new Set(shortcuts)].filter(id => !slots.includes(id));
  const vacancies = slots.flatMap((item,index) => item ? [] : [index]);
  if (!ids.length || ids.length > vacancies.length) return null;
  if (slot !== undefined && vacancies.includes(slot)) {
    vacancies.splice(vacancies.indexOf(slot), 1);
    vacancies.unshift(slot);
  }
  ids.forEach((id,index) => { slots[vacancies[index]] = id; });
  return {
    ...layout,
    pages: layout.pages.map(item => {
      if (item.id !== pageId && item.id !== source?.pageId) return item;
      const cards = item.id === source?.pageId ? item.cards.filter(card => card.id !== source.cardId) : item.cards;
      return { ...item, cards: cards.map(card => card.id === gridId ? withGridSlots(card, slots) : card) };
    }),
  };
}

export function gridAt(point: Point, cards: Card[], exclude?: string) {
  const hit = document.elementFromPoint(point.x, point.y);
  const element = hit?.closest<HTMLElement>("[data-launch-grid]")
    ?? hit?.closest(".dw-card[data-kind='grid']")?.querySelector<HTMLElement>("[data-launch-grid]");
  const card = cards.find(item => item.kind === "grid" && item.id === element?.dataset.launchGrid && item.id !== exclude);
  const at = Number(hit?.closest<HTMLElement>("[data-launch-slot]")?.dataset.launchSlot ?? -1);
  return element && card ? { element, card, slot: at >= 0 ? at : undefined } : undefined;
}

export function animateNextDrop(element: HTMLElement, point: Point) {
  element.dataset.gridArrival = JSON.stringify(point);
}

export function clearGridDrop(element: HTMLElement) {
  delete element.dataset.gridDrop;
  element.querySelector<HTMLElement>("[data-slot-preview]")?.removeAttribute("data-slot-preview");
  element.querySelector<HTMLElement>("[data-slot-hover]")?.removeAttribute("data-slot-hover");
}

export function previewGridDrop(grid: NonNullable<ReturnType<typeof gridAt>>, blocked: boolean) {
  clearGridDrop(grid.element);
  grid.element.dataset.gridDrop = blocked ? "blocked" : "ready";
  if (blocked) return;
  const slots = gridSlots(grid.card);
  const slot = grid.slot !== undefined && !slots[grid.slot] ? grid.slot : slots.indexOf(undefined);
  grid.element.querySelector<HTMLElement>(`[data-launch-slot="${slot}"]`)?.setAttribute("data-slot-preview", "");
}
