import type { Card, Entry } from "./desktopWorkbenchApi";
import { iconLook } from "./iconStyle";

export type AppView = "grid" | "list" | "icon";
export type ContainerPreferences = { view: AppView; name: string };

export const containerKey = (scope: string, cardId: string) =>
  "yilian.desktop.container." + JSON.stringify([scope, cardId]);

export function containerTitle(cardId: string) {
  const index = /^collection-(\d+)-/.exec(cardId)?.[1];
  return index === undefined ? "应用容器" : ["常用应用", "工作工具", "影音娱乐"][Number(index)] ?? "其他应用";
}

export function readContainer(raw: string | null, cardId: string): ContainerPreferences {
  let saved: Partial<ContainerPreferences> | null = null;
  if (raw) {
    try { saved = JSON.parse(raw); } catch { /* Legacy or incomplete preferences use the layout defaults. */ }
  }
  const name = typeof saved?.name === "string" ? saved.name.trim().slice(0, 28) : "";
  return { view: saved?.view === "icon" || saved?.view === "list" ? saved.view : "grid", name: name || containerTitle(cardId) };
}

// The expanded view keeps the saved slot order, including gaps, so a reorder
// from desktop edit mode also updates the list and the folded icon preview.
export function containerApps(slots: (string | undefined)[], entries: Entry[] | undefined, card: Card, theme: Parameters<typeof iconLook>[0]) {
  const catalog = new Map(entries?.map(entry => [entry.id, entry]));
  return slots.flatMap((id, index) => {
    if (!id) return [];
    const entry = catalog.get(id);
    const look = iconLook(theme, card, entry?.title ?? (entries ? "原快捷方式不可用" : "读取中…"), id);
    const shortcut:Card = { ...card, kind:"application", resource_id:id, cover_id:null };
    return [{ ...look, id, index, entry, shortcut }];
  });
}
export type AppItem = ReturnType<typeof containerApps>[number];

export function matchingApps(apps:AppItem[], query:string) {
  const search=query.trim().toLocaleLowerCase();
  return !search ? apps : apps.filter(app =>
    app.title.toLocaleLowerCase().includes(search) || app.entry?.title.toLocaleLowerCase().includes(search));
}

export function visibleAppCount(width:number, height:number, total:number) {
  if (width < 116 || height < 74) return 0;
  const fit = Math.floor((height - 38) / 36);
  return total<=fit ? total : Math.max(0,Math.floor((height - 66) / 36));
}
