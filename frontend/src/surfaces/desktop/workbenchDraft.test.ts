import { describe, expect, it } from "vitest";
import type { Layout } from "./desktopWorkbenchApi";
import { createDraft, editDraft, planPageTransfer, stepDraft, transferCard } from "./workbenchDraft";
import { MAX_CARDS_PER_PAGE, updatePage } from "./workbenchGrid";
import { collectShortcuts, gridSlots, moveGridIcon, selectGridIcons, unpackGridIcon } from "./workbenchGridDrop";

const start: Layout = {
  version: 1,
  pages: [
    { id: "day", name: "日常", groups: [{ id: "group", name: "常用" }], cards: [
      { id: "chat", kind: "conversation", resource_id: "thread", group_id: "group", x: 0, y: 0, w: 3, h: 2 },
    ] },
    { id: "work", name: "工作", groups: [], cards: [] },
  ],
};

describe("desktop draft history", () => {
  it("saves empty cells, swaps occupied cells and puts icons back on the desktop", () => {
    const grid = {id:"grid",kind:"grid" as const, x:0,y:0,w:2,h:2,shortcuts:["a","b"]};
    const page = {...start.pages[1],cards:[grid]};
    expect(gridSlots(grid)).toEqual(["a","b",undefined,undefined]);
    const moved = moveGridIcon(page,"grid","a","grid",3)!;
    expect(gridSlots(moved.cards[0])).toEqual([undefined,"b",undefined,"a"]);
    const swapped = moveGridIcon(moved,"grid","a","grid",1)!;
    expect(gridSlots(swapped.cards[0])).toEqual([undefined,"a",undefined,"b"]);
    expect(gridSlots(selectGridIcons(swapped.cards[0],["b","c"]))).toEqual(["c",undefined,undefined,"b"]);
    const unpacked = unpackGridIcon(swapped,"grid","a",8,{x:4,y:1})!;
    expect(gridSlots(unpacked.cards[0])).toEqual([undefined,undefined,undefined,"b"]);
    expect(unpacked.cards[1]).toMatchObject({kind:"application",resource_id:"a",x:4,y:1});
  });
  it("collects a loose shortcut and undoes its removal and the grid entry together", () => {
    const icon = { id: "app", kind: "application" as const, resource_id: "link", x: 1, y: 0, w: 1, h: 1 };
    const grid = { id: "grid", kind: "grid" as const, x: 0, y: 0, w: 2, h: 2 };
    const initial = updatePage(updatePage(start, "day", page=>({...page,cards:[icon]})), "work", page=>({...page,cards:[grid]}));
    const next = collectShortcuts(initial,"work","grid",["link"],{pageId:"day",cardId:icon.id})!;
    expect(next.pages[0].cards).toEqual([]);
    expect(next.pages[1].cards[0].shortcuts).toEqual(["link"]);
    const draft = editDraft(createDraft(0,initial),()=>next,"day","work");
    expect(stepDraft(draft,"undo")?.layout).toEqual(initial);
    expect(collectShortcuts(next,"work","grid",["link"])).toBeNull();
    expect(collectShortcuts(next,"work","grid",["one","two","three","four"])).toBeNull();
    expect(collectShortcuts(next,"work","grid",["one","two"])?.pages[1].cards[0].shortcuts).toEqual(["link","one","two"]);
  });
  it("undoes and redoes a cross-page move with its binding and dimensions", () => {
    const card = { ...start.pages[0].cards[0], group_id: null, x: 2 };
    const draft = createDraft(7, start);
    const moved = editDraft(draft, layout => transferCard(layout, "day", "work", card), "day", "work");
    expect(moved.layout.pages[0].cards).toEqual([]);
    expect(moved.layout.pages[1].cards).toEqual([card]);
    const undone = stepDraft(moved, "undo")!;
    expect(undone.pageId).toBe("day");
    expect(undone.layout).toEqual(start);
    const redone = stepDraft(undone, "redo")!;
    expect(redone.pageId).toBe("work");
    expect(redone.layout).toEqual(moved.layout);
    expect(redone.base).toBe(7);
  });

  it("skips equivalent edits and clears redo when a different edit is made", () => {
    const draft = createDraft(3, start);
    expect(editDraft(draft, layout => structuredClone(layout), "day")).toBe(draft);
    const rename = (name: string) => (layout: Layout) => ({
      ...layout, pages: [{ ...layout.pages[0], name }, layout.pages[1]],
    });
    const first = editDraft(draft, rename("整理"), "day");
    const reverted = stepDraft(first, "undo")!;
    const other = editDraft(reverted, rename("阅读"), "day");
    expect(stepDraft(other, "redo")).toBeNull();
    expect(stepDraft(other, "undo")?.layout).toEqual(start);
  });

  it("returns to the affected page when redoing edits made on separate pages", () => {
    const change = (id: string, name: string) => (layout: Layout) =>
      updatePage(layout, id, page => ({ ...page, name }));
    const first = editDraft(createDraft(3, start), change("day", "日常整理"), "day");
    const second = editDraft(first, change("work", "工作整理"), "work");
    const back = stepDraft(stepDraft(second, "undo")!, "undo")!;
    const firstAgain = stepDraft(back, "redo")!;
    expect(firstAgain.pageId).toBe("day");
    expect(firstAgain.layout).toEqual(first.layout);
    expect(stepDraft(firstAgain, "redo")?.pageId).toBe("work");
  });

  it("chooses a root-level vacancy on the destination and skips pages at capacity", () => {
    const card = start.pages[0].cards[0];
    const other = { ...card, id: "kept", group_id: null };
    const destination = { ...start.pages[1], cards: [other] };
    expect(planPageTransfer(destination, card, 6)).toEqual({ ...card, group_id: null, y: 2 });
    expect(planPageTransfer({ ...destination, cards: Array(MAX_CARDS_PER_PAGE).fill(other) }, card, 6)).toBeNull();
  });

  it("uses the hovered destination cell and retains the shortcut binding in a single transfer", () => {
    const source = { ...start.pages[0].cards[0], kind: "application" as const, resource_id: "shortcut", w: 1, h: 1 };
    const destination = { ...start.pages[1], cards: [{ ...source, id: "occupied", group_id: null, x: 3, y: 4 }] };
    const card = planPageTransfer(destination, source, 6, {x: 3, y: 4})!;
    expect(card).toEqual({ ...source, x: 2, y: 4, group_id: null });
    expect(destination.cards).toHaveLength(1);
    expect(planPageTransfer(destination, source, 6, {x: 4, y: 4})).toMatchObject({ x: 4, y: 4 });
  });
});
