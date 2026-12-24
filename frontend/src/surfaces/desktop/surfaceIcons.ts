import type { Card, DesktopPage, Entry, Layout } from "./desktopWorkbenchApi";
import { isShortcut, MAX_CARDS_PER_PAGE, projectCards, updatePage } from "./workbenchGrid";
import {isCurated} from "./sceneLayout";
import { gridSlots, withGridSlots } from "./workbenchGridDrop";

export interface SurfaceIcon extends Entry { steam?: boolean }

export function bindings(layout: Layout) {
  return new Set(layout.pages.flatMap(page => page.cards.flatMap(card =>
    isShortcut(card.kind) && card.resource_id ? [card.resource_id] : card.kind==="grid"?card.shortcuts??[]:[])));
}

export function removeIcon(layout: Layout, pageId: string, cardId: string, slot?: string): Layout {
  return updatePage(layout, pageId, page => ({ ...page, cards: page.cards.flatMap(card => {
    if (card.id !== cardId) return [card];
    if (!slot) return isShortcut(card.kind) ? [] : [card];
    if (card.kind !== "grid" || !card.shortcuts?.includes(slot)) return [card];
    return [withGridSlots(card,gridSlots(card).map(id => id === slot ? undefined : id))];
  }) }));
}

// Keep the user's existing placements. Fill the remaining cells down the left
// edge of the selected display, then continue on another page if needed.
export function arrangeSurface(layout: Layout, firstId: string | undefined, entries: SurfaceIcon[],
  columns: number, rows: number, hidden: string[]): Layout {
  if (!firstId || !entries.length || isCurated(layout.pages)) return layout;
  const available = new Set(entries.map(item => item.id));
  // Existing explicit pins (including grid slots) win over old generated tiles.
  const pages = layout.pages.map(page => {
    const pinned=new Set(page.cards.flatMap(c=>
    c.id.startsWith("win-")?[]:isShortcut(c.kind)&&c.resource_id?[c.resource_id]:c.kind==="grid"?c.shortcuts??[]:[]));
    return {...page,cards:page.cards.filter(card=>{
    if(!card.id.startsWith("win-")||!card.resource_id)return true;
    if(!available.has(card.resource_id)||pinned.has(card.resource_id)||hidden.includes(card.resource_id))return false;
    pinned.add(card.resource_id);
    return true;
  })};});
  const assigned = bindings({...layout,pages});
  const skipped = new Set(hidden);
  const first = pages.find(page => page.id === firstId)!;
  const candidates = [first, ...pages.filter(p => p.id.startsWith("surface-") && p.id !== firstId && p.monitor_id === first.monitor_id)];
  const queue = [...new Map(entries.map(e=>[e.id,e])).values()].filter(entry => !assigned.has(entry.id) && !skipped.has(entry.id))
    .sort((a,b) => Number(!!a.steam) - Number(!!b.steam) || a.title.localeCompare(b.title,"zh-CN",{numeric:true}));
  let serial = 1;
  for (let index=0; queue.length; index++) {
    let page: DesktopPage = candidates[index];
    if (!page) {
      while (pages.some(p => p.id === "surface-" + serial)) serial++;
      page = {id:"surface-" + serial, name:"桌面 " + (serial + 1), monitor_id:first.monitor_id, groups:[], cards:[]};
      pages.push(page);
    }
    const occupied = new Set<number>();
    const reserve = (card: Card) => {
      for (let y=card.y; y<card.y+card.h; y++) {
        for (let x=card.x; x<card.x+card.w; x++) occupied.add(y*64+x);
      }
    };
    const root = page.cards.filter(card => !card.group_id);
    root.forEach(reserve);
    projectCards(root, columns).forEach(reserve);
    for (let x=0; x<columns && queue.length; x++) for (let y=0; y<rows && queue.length; y++) {
      const next = queue[0];
      const h = next.steam ? 2 : 1;
      if (page.cards.length >= MAX_CARDS_PER_PAGE || occupied.has(y*64+x) ||
        (h === 2 && ((y+1 >= rows && rows > 1) || occupied.has((y+1)*64+x)))) continue;
      const card: Card = {id:"win-"+next.id, kind:next.steam ? "game":"application",resource_id:next.id, x,y,w:1,h};
      reserve(card);
      page.cards.push(card);
      queue.shift();
    }
  }
  return {...layout,pages};
}
