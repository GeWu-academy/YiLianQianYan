import { describe, expect, it } from "vitest";
import type { Card, Layout } from "./desktopWorkbenchApi";
import { swapShortcutCells } from "./workbenchGrid";
import { collectShortcuts, gridSlots, unpackToPage } from "./workbenchGridDrop";
import { previewSlot } from "./useGridIconMove";

const a: Card = { id:"a", kind:"application", resource_id:"app", x:0, y:0, w:1, h:1 };
const b: Card = { ...a, id:"b", resource_id:"other", x:1, display:{no_glow:true} };
const g: Card = { id:"grid", kind:"grid", shortcuts:["first"], shortcut_slots:{first:2}, x:3, y:0, w:2, h:2 };
const h: Card = { ...g, id:"dock", shortcuts:["second"], shortcut_slots:{second:1} };
const layout: Layout = { version:4, pages:[
  {id:"p1", name:"日常", groups:[], cards:[a,b,g]},
  {id:"p2", name:"工具", groups:[], cards:[h]},
] };
const origin = {pageId:"p1",cardId:"grid",fromGrid:true};

describe("desktop icon moves", () => {
  it("exchanges only loose shortcuts and keeps their individual settings", () => {
    const page = layout.pages[0];
    const next = swapShortcutCells(page, a, b, 8)!;
    expect(next.cards).toEqual([{...a,x:1},{...b,x:0},g]);
    expect(swapShortcutCells(page, a, g, 8)).toBeUndefined();
    expect(swapShortcutCells(page, a, a, 8)).toBeUndefined();
    expect(page.cards[0].x).toBe(0);
  });

  it("moves an icon from a grid to another page without deleting the grid", () => {
    const next = unpackToPage(layout, "p1", "grid", "first", "p2", 8, {x:2,y:2})!;
    expect(next.pages[0].cards[2]).toMatchObject({id:"grid", shortcuts:[]});
    expect(next.pages[1].cards[1]).toMatchObject({kind:"application", resource_id:"first",x:2,y:2});
    expect(layout.pages[0].cards[2]).toEqual(g);
    expect(unpackToPage(layout, "p1", "grid", "unknown", "p2", 8, a)).toBeNull();
  });

  it("swaps occupied slots on two pages in the same layout revision", () => {
    const next = collectShortcuts(layout, "p2", "dock", ["first"], origin, 1)!;
    expect(gridSlots(next.pages[0].cards[2])).toEqual([undefined, undefined, "second", undefined]);
    expect(gridSlots(next.pages[1].cards[0])).toEqual([undefined, "first", undefined, undefined]);
    expect(collectShortcuts(next, "p2", "dock", ["first"], origin, 2)).toBeNull();
  });

  it("recognizes the original slot collection after a refreshed snapshot", () => {
    const element = {dataset:{}, querySelector:()=>null} as unknown as HTMLElement;
    const target = {element, card:{...g}, slot:3};
    expect(previewSlot(target, g, "first", true)).toBeUndefined();
    expect(previewSlot(target, g, "first", false)).toBeTruthy();
    const next = collectShortcuts(layout, "p1", "grid", ["first"], origin, 3)!;
    expect(gridSlots(next.pages[0].cards[2])[3]).toBe("first");
    expect(collectShortcuts(layout, "p1", "grid", ["first"], origin, 2)).toBeNull();
  });
});
