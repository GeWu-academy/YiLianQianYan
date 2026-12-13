import { describe, expect, it } from "vitest";
import { toolbarPosition } from "./workbenchToolbar";

describe("desktop edit bar", () => {
  const bar = { width: 380, height: 44 };
  const clock = { left: 714, right: 864, top: 20, bottom: 170 };
  it("keeps the bar centered when side widgets leave room", () => {
    expect(toolbarPosition(1024, 768, bar, [clock])).toEqual({x:512, top:10});
  });
  it("slips left of the clock without pushing widgets into another row", () => {
    expect(toolbarPosition(1280, 800, bar, [clock])).toEqual({x:516, top:10});
  });
  it("uses the opposite edge when the top row is full and leaves lower controls clear", () => {
    const top = { ...clock, left: 0, right: 1024 };
    const tools = { left: 400, right: 450, top: 575, bottom: 590 };
    expect(toolbarPosition(460, 600, bar, [tools, top])).toEqual({x:202, top:546});
  });
});
