import type { Card, DesktopPage, Layout } from "./desktopWorkbenchApi";
import { firstScreenVacancy, MAX_CARDS_PER_PAGE, upsertCard } from "./workbenchGrid";

const HISTORY_LIMIT = 50;

type Frame = { layout: Layout; pageId?: string };
type Edit = { before: Frame; after: Frame };
export type Draft = Frame & { base: number; original: Layout; past: Edit[]; future: Edit[] };
export type HistoryDirection = "undo" | "redo";

export function createDraft(base: number, layout: Layout): Draft {
  return { base, original: layout, layout, past: [], future: [] };
}

export function editDraft(
  draft: Draft,
  edit: (layout: Layout) => Layout,
  from?: string,
  to = from,
): Draft {
  const layout = edit(draft.layout);
  if (layout === draft.layout || JSON.stringify(layout) === JSON.stringify(draft.layout)) return draft;
  const change = { before: { layout: draft.layout, pageId: from }, after: { layout, pageId: to } };
  const past = [...draft.past, change].slice(-HISTORY_LIMIT);
  return { ...draft, layout, pageId: to, past, future: [] };
}

export function stepDraft(draft: Draft, direction: HistoryDirection): Draft | null {
  const steps = direction === "undo" ? draft.past : draft.future;
  const change = steps[steps.length - 1];
  if (!change) return null;
  const remaining = steps.slice(0, -1);
  return direction === "undo"
    ? { ...draft, ...change.before, past: remaining, future: [...draft.future, change] }
    : { ...draft, ...change.after, past: [...draft.past, change], future: remaining };
}

export function transferCard(layout: Layout, sourceId: string, destinationId: string, card: Card): Layout {
  const source = layout.pages.find(page => page.id === sourceId);
  const destination = layout.pages.find(page => page.id === destinationId);
  if (!source?.cards.some(item => item.id === card.id) || !destination || source === destination) return layout;
  return {
    ...layout,
    pages: layout.pages.map(page => {
      if (page === source) return { ...page, cards: page.cards.filter(item => item.id !== card.id) };
      if (page === destination) return upsertCard(page, card);
      return page;
    }),
  };
}

export function planPageTransfer(destination: DesktopPage, card: Card, columns: number, near = {x: card.x, y: card.y}): Card | null {
  if (destination.cards.length >= MAX_CARDS_PER_PAGE) return null;
  const detached = { ...card, group_id: null };
  const cell = firstScreenVacancy(destination, detached, Math.max(columns, detached.w), near);
  return cell ? { ...detached, ...cell } : null;
}
