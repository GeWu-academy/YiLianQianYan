import { useEffect, useState } from "react";

const clamp = (step: number) => Math.max(0, Math.min(2, Math.trunc(step)));

export function useShortcutScale(scope: string, page: string | undefined) {
  const [scales, setScales] = useState<Record<string, number>>({});
  const key = `yilian.desktop.icon-scale.${scope}.${page ?? ""}`;
  const stored = Number(localStorage.getItem(key) ?? "1");
  const step = scales[key] ?? (Number.isFinite(stored) ? clamp(stored) : 1);
  useEffect(() => {
    if (page && scales[key] !== undefined) localStorage.setItem(key, String(scales[key]));
  }, [key, page, scales]);
  function zoom(delta: number) {
    setScales(previous => {
      const next = clamp((previous[key] ?? step) + delta);
      if (next === (previous[key] ?? step)) return previous;
      return { ...previous, [key]: next };
    });
  }
  return { step, zoom };
}
