import type { SpaceMemory } from "./MemorySpaceView";

export type MemoryDepthView = "recent" | "core";

export function memorySpaceDrag(button: number, spaceHeld: boolean, object: boolean, leftOrbit: boolean) {
  if (button === 1) return { mode: "orbit" as const, mask: 4 };
  if (button === 2) return { mode: "pan" as const, mask: 2 };
  if (button !== 0) return null;
  if (spaceHeld) return { mode: "pan" as const, mask: 1 };
  if (object) return null;
  return { mode: leftOrbit ? "orbit" as const : "pan" as const, mask: 1 };
}

export function visibleMemorySpaceItems(items: SpaceMemory[], view: MemoryDepthView) {
  let hiddenVersions = 0;
  const visible = items.map(item => {
    const latest = [...item.versions].sort((first, second) => second.layer - first.layer);
    const recentIds = new Set(latest.slice(0, view === "core" ? 1 : 5).map(version => version.version_id));
    const versions = item.versions.filter(version => version.layer === 0 || version.version_id === item.currentVersionId
      || ((view === "recent" || !item.currentVersionId) && recentIds.has(version.version_id)));
    hiddenVersions += item.versions.length - versions.length;
    return { ...item, versions };
  });
  return { items: visible, hiddenVersions };
}
