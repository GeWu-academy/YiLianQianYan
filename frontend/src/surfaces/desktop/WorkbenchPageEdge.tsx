import { ArrowDown, ArrowUp } from "lucide-react";
import type { CSSProperties } from "react";

export const PAGE_DWELL = 450;
export const edgeDepth = () => Math.min(48, innerHeight / 5);

type EdgeProps = { direction: number; name: string; x?: number; armed: boolean };

export default function WorkbenchPageEdge({ direction, name, x, armed }: EdgeProps) {
  const previous = direction < 0;
  const Arrow = previous ? ArrowUp : ArrowDown;
  // Only an OLE drag needs a window across the full edge. Keep its visual
  // feedback inside a small pill so targets underneath stay visible.
  return <div className="dw-page-edge" data-page-edge={previous ? "previous" : "next"}
    data-native-drop-edge={x === undefined ? direction : undefined} data-desktop-region=""
    style={{ "--edge-x": x === undefined ? "50%" : x + "px", "--dwell": PAGE_DWELL + "ms" } as CSSProperties}>
    <div className="dw-edge-hint" data-armed={armed} data-desktop-region={x === undefined ? "" : undefined} role={armed ? "status" : undefined}>
      <Arrow size={16} aria-hidden="true"/>
      <span>{previous ? "上一页" : "下一页"} · {name}</span>
    </div>
  </div>;
}
