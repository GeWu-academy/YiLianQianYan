import { describe, expect, it } from "vitest";
import { memorySpaceDrag, visibleMemorySpaceItems } from "./memorySpaceInput";
import type { SpaceMemory } from "./MemorySpaceView";

describe("memory space input", () => {
  it("reserves ordinary node clicks and supports orbit and both requested pan gestures", () => {
    expect(memorySpaceDrag(0, false, false, true)).toEqual({ mode: "orbit", mask: 1 });
    expect(memorySpaceDrag(0, true, false, true)).toEqual({ mode: "pan", mask: 1 });
    expect(memorySpaceDrag(2, false, false, true)).toEqual({ mode: "pan", mask: 2 });
    expect(memorySpaceDrag(1, false, true, true)).toEqual({ mode: "orbit", mask: 4 });
    expect(memorySpaceDrag(0, false, true, true)).toBeNull();
    expect(memorySpaceDrag(0, false, false, false)).toEqual({ mode: "pan", mask: 1 });
  });

  it("keeps the exact revision layers of the base, active version, and recent history", () => {
    const item: SpaceMemory = { id: "memory", label: "调研记录", x: 0, y: 0, currentVersionId: "v2",
      versions: Array.from({ length: 12 }, (_, layer) => ({
        version_id: `v${layer}`, revision: layer + 1, layer, baseline: false,
        content: '', source:'manual', status:'active', recorded_at:0, reason:'created',
      })) };
    const recent = visibleMemorySpaceItems([item], "recent");
    expect(recent.items[0].versions.map(version => version.layer)).toEqual([0, 2, 7, 8, 9, 10, 11]);
    expect(recent.hiddenVersions).toBe(5);
    expect(visibleMemorySpaceItems([item], "core").items[0].versions.map(version => version.version_id)).toEqual(["v0", "v2"]);
  });
});
