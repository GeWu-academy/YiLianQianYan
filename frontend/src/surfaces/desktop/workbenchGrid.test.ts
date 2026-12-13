import { describe, expect, it } from "vitest";
import type { Card, DesktopPage, Layout, Snapshot } from "./desktopWorkbenchApi";
import { commitScreenPlacement, describeCard, firstScreenVacancy, firstVacancy, initialDesktopLayout, MAX_ROWS, pageOnMonitor, placementError, projectCards, upsertCard } from "./workbenchGrid";
import { portableLayout } from "./WorkbenchLibraryDialog";
import { visibleGridSlots } from "./WorkbenchLaunchGrid";
import { gridSlots } from "./workbenchGridDrop";
import { placeShortcuts } from "./WorkbenchShortcutPicker";

function card(id: string, props: Partial<Card> = {}): Card {
  return { id, kind: "conversation", resource_id: "thread-1", x: 0, y: 0, w: 3, h: 2, ...props };
}
function page(id: string, cards: Card[] = [], monitor_id?: string): DesktopPage {
  return { id, name: id, cards, groups: [], monitor_id };
}
const snapshot: Snapshot = {
  scope: "profile",
  revision: 2,
  low_memory: false,
  layout: { version: 1, pages: [page("day")] },
  catalog: {
    workspaces: [],
    conversations: [{ id: "thread-1", title: "继续实验", status: "idle" }],
    covers: [],
    approvals: [{ id: "task-pending", title: "审批请求", status: "pending" }],
    settled_approvals: [{ id: "task-finished", title: "审批请求", status: "rejected" }],
  },
};
describe("desktop workbench grid", () => {
  it("places portrait games in two vertical cells without resizing ordinary launchers", () => {
    const destination = page("games", []);
    const covers = placeShortcuts(destination, "game", ["one", "two"], 1, "");
    expect(covers).toMatchObject([
      { kind: "game", x: 0, y: 0, w: 1, h: 2, resource_id: "one" },
      { kind: "game", x: 0, y: 2, w: 1, h: 2, resource_id: "two" },
    ]);
    expect(placeShortcuts(destination, "application", ["one"], 1, "")?.[0]).toMatchObject({w: 1, h: 1});
  });
  it("removes unused rows only from the narrow dock's read-only projection", () => {
    const saved = card("dock", { kind: "grid", w: 5, h: 1, shortcuts: ["app"] });
    const slots = gridSlots(saved);
    expect(visibleGridSlots(slots, 2, false)).toEqual(["app", undefined]);
    expect(visibleGridSlots(slots, 2, true)).toHaveLength(5);
    expect(visibleGridSlots(slots, 5, false)).toEqual(["app", undefined, undefined, undefined, undefined]);
  });
  it("preserves gaps before the last shortcut when projecting onto two columns", () => {
    const saved = card("nine", { kind: "grid", w: 3, h: 3, shortcuts: ["app"], shortcut_slots: { app: 8 } });
    const shown = visibleGridSlots(gridSlots(saved), 6, false);
    expect(shown).toHaveLength(9);
    expect(shown.indexOf("app")).toBe(8);
  });
  it("preserves neighbors and rejects overlaps or out-of-range movement", () => {
    const left = card("left");
    const right = card("right", { x: 3 });
    const day = page("day", [left, right]);
    expect(placementError(day, left, { x: 1, y: 1 })).toBe("这个位置已有卡片");
    expect(placementError(day, left, { x: 1, y: 2 })).toBe("");
    expect(placementError(day, left, { x: 0, y: 0 })).toBe("");
    expect(placementError(day, left, { x: -1, y: 0 })).toBe("已到布局边界");
    expect(placementError(day, left, { x: 4, y: 0 }, 6)).toBe("已到布局边界");
    expect(placementError(day, left, { x: 0, y: MAX_ROWS - 1 })).toBe("已到布局边界");
    expect(day.cards).toEqual([left, right]);
  });
  it("finds the first vacant rectangle within each group and reports a full grid", () => {
    const group = card("group", { group_id: "weekly", w: 2, h: 3 });
    const day = page("day", [card("root", { w: 6, h: MAX_ROWS }), group]);
    expect(firstVacancy(day, card("extra"), 6)).toBeNull();
    expect(firstVacancy(day, card("extra", { group_id: "weekly" }), 6)).toEqual({ x: 2, y: 0 });
    expect(firstVacancy(day, card("extra", { group_id: "other" }), 6)).toEqual({ x: 0, y: 0 });
  });
  it("uses the desktop width for placement and takes a card's width into account at the edge", () => {
    const day = page("day", [card("left", { w: 6 })]);
    const right = card("right");
    expect(firstVacancy(day, right, 36)).toEqual({ x: 6, y: 0 });
    expect(placementError(day, right, { x: 33, y: 5 }, 36)).toBe("");
    expect(placementError(day, right, { x: 34, y: 5 }, 36)).toBe("已到布局边界");
  });
  it("retains a large grid preset on two columns without overlapping stored or projected widgets", () => {
    const grid=card("large",{kind:"grid",w:4,h:4,resource_id:null});
    const current=page("narrow",[card("right",{x:3,w:1,h:1}),card("left",{x:0,w:1,h:1})]);
    const at=firstScreenVacancy(current,grid,2,{x:1,y:0},4)!;
    expect(at).toEqual({x:0,y:1});
    const next=upsertCard(current,{...grid,...at});
    expect(projectCards(next.cards,2).find(c=>c.id==="large")?.w).toBe(2);
    expect(projectCards(next.cards,6).find(c=>c.id==="large")).toMatchObject({w:4,h:4,...at});
  });
  it("places a new card in the nearest free spot even above the click", () => {
    const day = page("day", [card("block", { x: 0, y: 2, w: 7, h: 8 })]);
    expect(firstVacancy(day, card("new", { w: 1, h: 1 }), 12, { x: 3, y: 2 })).toEqual({ x: 3, y: 1 });
    expect(firstVacancy(day, card("new", { w: 2, h: 2 }), 12, { x: 12, y: 0 })).toEqual({ x: 10, y: 0 });
    expect(firstVacancy(day, card("new", { w: 1, h: 1 }), 12, { x: NaN, y: NaN })).toEqual({ x: 0, y: 0 });
  });
  it("updates independent instances even when they share one business binding", () => {
    const a = card("a"),
      b = card("b", { x: 3 });
    const old = page("day", [a, b]);
    const next = upsertCard(old, { ...b, y: 3, resource_id: "thread-2" });
    expect(next.cards[0]).toBe(a);
    expect(next.cards[1].resource_id).toBe("thread-2");
    expect(next.cards[1].y).toBe(3);
    expect(old.cards[1]).toBe(b);
  });
  it("keeps a tall component in view at the bottom edge of a scrolled page", () => {
    const origin = { x: 5, y: 25, firstRow: 20, endRow: 26 };
    expect(firstScreenVacancy(page("late"), card("clock", { w: 2, h: 3 }), 6, origin))
      .toEqual({ x: 4, y: 23 });
    const occupied = page("late", [card("block", { x: 0, y: 20, w: 6, h: 6 })]);
    expect(firstScreenVacancy(occupied, card("clock", { w: 2, h: 3 }), 6, origin))
      .toEqual({ x: 4, y: 26 });
  });
  it("reflows narrow screens without losing, overlapping or rewriting logical cards", () => {
    const cards = [card("a", { x: 0, w: 2 }), card("b", { x: 2, w: 4 }), card("c", { y: 2, w: 6, h: 1 })];
    const original = structuredClone(cards);
    for (const columns of [2, 4]) {
      const projection = projectCards(cards, columns);
      expect(projection.map((item) => item.id)).toEqual(["a", "b", "c"]);
      const occupied = new Set<string>();
      for (const item of projection) {
        expect(item.x + item.w).toBeLessThanOrEqual(columns);
        for (let x = item.x; x < item.x + item.w; x++)
          for (let y = item.y; y < item.y + item.h; y++) {
            const cell = [x, y].join(",");
            expect(occupied.has(cell)).toBe(false);
            occupied.add(cell);
          }
      }
    }
    expect(projectCards(cards, 6)).toBe(cards);
    expect(cards).toEqual(original);
  });
  it("projects only cards outside the display without shifting cards that still fit", () => {
    const cards = [card("left", { x: 2 }), card("right", { x: 35 })];
    const projection = projectCards(cards, 14);
    expect(projection[0]).toBe(cards[0]);
    expect(projection[1].id).toBe("right");
    expect(projection[1]).toMatchObject({ x: 11, y: 0 });
    expect(cards[1].x).toBe(35);
    expect(projectCards(cards, 40)).toBe(cards);
  });
  it("finds a new slot against both the visible cards and their saved footprints", () => {
    const day = page("day", [card("wide", { x: 6, w: 2, h: 1 })]);
    expect(firstScreenVacancy(day, card("new", { w: 1, h: 1 }), 5, { x: 4, y: 0 })).toEqual({ x: 4, y: 1 });
  });
  it("saves the displayed drop position and adjusts only a displaced card whose saved position conflicts", () => {
    const day = page("day", [
      card("fixed", { x: 2, w: 2 }),
      card("outlying", { x: 4, w: 4 }),
      card("moving", { x: 4, y: 4, w: 1, h: 1 }),
    ]);
    expect(projectCards(day.cards, 6)[1]).toMatchObject({ x: 2, y: 2 });
    const next = commitScreenPlacement(day, { ...day.cards[2], y: 0 }, 6)!;
    expect(next.cards[0]).toBe(day.cards[0]);
    expect(next.cards[1]).toMatchObject({ x: 2, y: 2, w: 4 });
    expect(projectCards(next.cards, 6)[2]).toMatchObject({ x: 4, y: 0 });
    expect(day.cards[1]).toMatchObject({ x: 4, y: 0 });
  });
  it("keeps the saved size when moving a card whose display is narrower than the card", () => {
    const day = page("day", [card("wide", { w: 6 })]);
    const displayed = projectCards(day.cards, 4)[0];
    const next = commitScreenPlacement(day, { ...displayed, y: 4 }, 4, true)!;
    expect(next.cards[0]).toMatchObject({ x: 0, y: 4, w: 6 });
    expect(projectCards(next.cards, 4)[0]).toMatchObject({ x: 0, y: 4, w: 4 });
  });
  it("temporarily exposes pages from disconnected displays and restores affinity on reconnect", () => {
    const all = [page("all"), page("desk", [], "primary"), page("projector", [], "secondary")];
    expect(pageOnMonitor(all, "primary", ["primary"])).toEqual(all);
    expect(pageOnMonitor(all, "primary", ["primary", "secondary"])).toEqual(all.slice(0, 2));
    expect(pageOnMonitor(all, "secondary", ["primary", "secondary"])).toEqual([all[0], all[2]]);
    expect(all[2].monitor_id).toBe("secondary");
  });
});

describe("desktop card data", () => {
  it("disables unresolved and already-processed references while keeping their state visible", () => {
    const approval = card("a", { kind: "approval", resource_id: "task-pending" });
    expect(describeCard(approval, snapshot).target?.id).toBe("task-pending");
    expect(describeCard({ ...approval, resource_id: "task-finished" }, snapshot)).toEqual({
      title: "审批请求",
      status: "已拒绝",
      target: undefined,
    });
    expect(describeCard({ ...approval, resource_id: "missing" }, snapshot).target).toBeUndefined();
    expect(describeCard({ ...approval, resource_id: null }, snapshot).title).toBe("1 项待确认任务");
    expect(describeCard(card("missing", { resource_id: null }), snapshot)).toMatchObject({title:"继续对话",status:"编辑时右键设置内容"});
  });
  it("exports geometry and user labels without profile bindings, cover, monitor or catalog data", () => {
    const day = {
      ...page("day", [card("cloned", { group_id: "weekly" })], "desk-monitor"),
      groups: [{ id: "weekly", name: "本周" }],
      cover_id: "private-cover",
      density: "compact" as const,
    };
    const layout = portableLayout({ version: 1, pages: [day] });
    expect(layout.pages[0]).toMatchObject({
      id: "day",
      density: "compact",
      groups: day.groups,
      cards: [{ id: "cloned", kind: "conversation", group_id: "weekly", x: 0, y: 0, w: 3, h: 2 }],
    });
    expect(layout.pages[0]).not.toHaveProperty("cover_id");
    expect(layout.pages[0]).not.toHaveProperty("monitor_id");
    expect(layout.pages[0].cards[0]).not.toHaveProperty("resource_id");
    expect(day.cards[0].resource_id).toBe("thread-1");
  });
});

describe("placement of the initial desktop components", () => {
  const seed: Layout = { version: 1, pages: [{ id: "daily", name: "日常", groups: [], cards: [
    { id: "clock", kind: "clock", x: 0, y: 0, w: 2, h: 2 },
    { id: "pending", kind: "approval", x: 2, y: 0, w: 4, h: 2 },
  ] }] };

  it.each([
    [12, [[10, 0, 2], [6, 0, 4]]],
    [5, [[3, 0, 2], [1, 2, 4]]],
    [1, [[0, 0, 1], [0, 2, 1]]],
  ] as const)("right-aligns the default pair inside %i columns", (columns, expected) => {
    const [page] = initialDesktopLayout(seed, 0, columns).pages;
    expect(page.cards.map(card => [card.x, card.y, card.w])).toEqual(expected);
    expect(page.cards.every(card => !placementError(page, card, card, columns))).toBe(true);
    expect(seed.pages[0].cards[0].x).toBe(0);
  });

  it("leaves an existing revision and a customized revision-zero layout at their saved positions", () => {
    expect(initialDesktopLayout(seed, 1, 12)).toBe(seed);
    const changed = structuredClone(seed);
    changed.pages[0].cards[0].y = 4;
    expect(initialDesktopLayout(changed, 0, 12)).toBe(changed);
  });
});
