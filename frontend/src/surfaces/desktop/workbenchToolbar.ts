type Rect = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

/** Find the closest clear space to the top center, then try the bottom edge. */
export function toolbarPosition(width: number, height: number, bar: {width:number; height:number}, obstacles: Rect[]) {
  const half = bar.width / 2;
  const center = width / 2;
  const margin = 8;
  for (const top of [10, height - bar.height - 10]) {
    const occupied = obstacles.filter(box => box.bottom + margin > top && box.top - margin < top + bar.height)
      .sort((a, b) => a.left - b.left);
    let start = margin;
    let best: number | undefined;
    for (const box of [...occupied, { left: width, right: width }]) {
      const end = box.left - margin;
      if (end - start >= bar.width) {
        const x = Math.min(end - half, Math.max(start + half, center));
        if (best === undefined || Math.abs(center - x) < Math.abs(center - best)) best = x;
      }
      start = Math.max(start, box.right + margin);
    }
    if (best !== undefined) return { x: best, top };
  }
  return { x: center, top: 10 };
}
