import { createContext } from "react";
import type { Card } from "./desktopWorkbenchApi";
import type { Appearance } from "./desktopAppearance";

export const materials = [
  {id:"auto", label:"跟随桌面"},
  {id:"glass", label:"通透玻璃"},
  {id:"mist", label:"雾面玻璃"},
  {id:"none", label:"无底板"},
] as const;
export type IconStyle = {
  alias?: string;
  material?: typeof materials[number]["id"];
  caption?: "show" | "hide";
};
export type IconStyles = Record<string,IconStyle>;
export const IconTheme = createContext<Pick<Appearance,"icons"|"labels"|"tiles">>({tiles:true,labels:true});

export function readIconStyles(input: unknown): IconStyles {
  const entries: [string,IconStyle][] = [];
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const [id, raw] of Object.entries(input)) {
      if (!raw || typeof raw !== "object") continue;
      const style:IconStyle={};
      if (typeof raw.alias==="string" && raw.alias.trim()) style.alias=raw.alias.trim().slice(0,64);
      if (raw.material!=="auto" && materials.some(m=>m.id===raw.material)) style.material=raw.material;
      if (raw.caption==="show" || raw.caption==="hide") style.caption=raw.caption;
      if (Object.keys(style).length) entries.push([id,style]);
    }
  }
  return Object.fromEntries(entries);
}

export function iconLook(theme: Pick<Appearance,"icons"|"labels"|"tiles">, card:Card, title:string, slot?:string) {
  const style=theme.icons?.[slot ?? card.resource_id ?? ""];
  const visible=style?.caption ? style.caption==="show" : theme.labels && !card.display?.compact;
  // A grid is already a glass container. Only an explicit per-icon choice adds a second layer.
  const tile=style?.material && style.material!=="auto" ? style.material :
    !slot && theme.tiles && !card.display?.no_background ? "glass" : "none";
  return {title:style?.alias||title, visible, tile};
}

export function changeIcon(theme: Appearance, id:string, patch:IconStyle): Appearance {
  const icons={...theme.icons};
  const clean=readIconStyles({[id]:patch})[id];
  if(clean) icons[id]=clean;
  else delete icons[id];
  return {...theme,icons:Object.keys(icons).length ? icons : undefined};
}
