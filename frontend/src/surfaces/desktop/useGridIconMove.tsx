import { useCallback, type PointerEvent } from "react";
import type { Card } from "./desktopWorkbenchApi";
import { gridAt, gridSlots } from "./workbenchGridDrop";

export type BeginMove = (event: PointerEvent<HTMLElement>, stored: Card, display: Card, gridId?: string) => void;

// A slot is a single icon, even if the containing widget spans several cells.
// The page-level gesture keeps the pointer while switching between pages.
export function useGridIconMove(gridId: string, begin: BeginMove) {
  return useCallback((event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0) return;
    const icon: Card = { id: crypto.randomUUID(), kind: "application", resource_id: id, x: 0, y: 0, w: 1, h: 1 };
    begin(event, icon, icon, gridId);
  }, [begin, gridId]);
}

export function previewSlot(target: NonNullable<ReturnType<typeof gridAt>>, origin: Card, id: string, samePage: boolean) {
  const { element, card, slot } = target;
  if (slot === undefined) return;
  const other = gridSlots(card)[slot];
  // A same-revision refresh replaces the JS objects while the pointer is held.
  if ((!samePage || origin.id !== card.id) && (card.shortcuts?.includes(id) || (other && origin.shortcuts?.includes(other)))) {
    element.dataset.gridDrop = "blocked";
    return "格子里已有相同图标";
  }
  element.querySelector<HTMLElement>(`[data-launch-slot="${slot}"]`)?.setAttribute("data-slot-hover", "true");
}
