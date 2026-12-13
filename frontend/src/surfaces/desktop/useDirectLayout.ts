import { useEffect, useState } from "react";
import { saveLayout, type Layout, type Snapshot } from "./desktopWorkbenchApi";

// In simple mode a drop is one edit. Show it immediately, then replace the
// preview with the authoritative snapshot, or reveal the old layout on failure.
export function useDirectLayout(snapshot: Snapshot, accept: (next: Snapshot) => void,
  run: (operation: () => Promise<void>) => Promise<void>, select: (id: string) => void) {
  const [pending, setPending] = useState<Layout>();
  const [removed, setRemoved] = useState<{layout: Layout; revision:number}>();
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [removed]);
  function commit(current: Layout, next: Layout, sourceId?: string, removing = false) {
    if (current === next || JSON.stringify(current) === JSON.stringify(next)) return;
    void run(async () => {
      setPending(next);
      try {
        const saved = await saveLayout(snapshot.scope, snapshot.revision, next);
        accept(saved);
        setRemoved(removing ? {layout:current, revision:saved.revision} : undefined);
      } catch (error) {
        if (sourceId) select(sourceId);
        throw error;
      } finally {
        setPending(undefined);
      }
    });
  }
  const undo = removed?.revision === snapshot.revision ? () => commit(snapshot.layout, removed.layout) : undefined;
  return { pending, commit, undo };
}
