import { useLayoutEffect, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

// A saved layout can be taller than the current monitor, with no card in view
// to receive wheel events. Only expose the controls for those longer pages.
export default function WorkbenchScrollControls({ panel }: { panel: RefObject<HTMLDivElement> }) {
  const [ends, setEnds] = useState({ up: false, down: false });
  useLayoutEffect(() => {
    const pane = panel.current;
    if (!pane) return;
    const update = () => {
      const limit = pane.scrollHeight - pane.clientHeight;
      const up = pane.scrollTop > 0.5;
      const down = pane.scrollTop < limit - 0.5;
      setEnds(previous => previous.up === up && previous.down === down ? previous : { up, down });
    };
    const size = new ResizeObserver(update);
    const bind = () => {
      size.disconnect();
      size.observe(pane);
      for (const child of pane.children) size.observe(child);
      update();
    };
    // A cover can arrive asynchronously, and groups can be added or removed.
    const content = new MutationObserver(bind);
    content.observe(pane, { childList: true });
    bind();
    pane.addEventListener("scroll", update);
    return () => {
      size.disconnect();
      content.disconnect();
      pane.removeEventListener("scroll", update);
    };
  }, [panel]);
  if (!(ends.up || ends.down)) return null;

  function step(direction: number) {
    const pane = panel.current!;
    const distance = Math.max(pane.clientHeight * .7, pane.clientHeight - 80);
    const smooth = pane.closest('[data-motion="true"]') && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    pane.scrollBy({ top: direction * distance, behavior: smooth ? "smooth" : "instant" });
  }
  return <div className="dw-scroll-controls" role="group" aria-label="查看本页内容" data-desktop-region=""
    onWheel={event => {
      if (!event.ctrlKey && !event.shiftKey) panel.current?.scrollBy({ top: event.deltaY });
    }}>
    <button type="button" disabled={!ends.up} onClick={() => step(-1)} aria-label="向上查看桌面内容">
      <ChevronUp size={16} />
    </button>
    <button type="button" disabled={!ends.down} onClick={() => step(1)} aria-label="向下查看桌面内容">
      <ChevronDown size={16} />
    </button>
  </div>;
}
