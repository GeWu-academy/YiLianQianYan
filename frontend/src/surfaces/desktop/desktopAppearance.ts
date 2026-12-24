import { useEffect, useState, type CSSProperties } from "react";
import { CYRENE_SEMANTIC_TOKENS } from "../../theme/presets";
import { readIconStyles, type IconStyles } from "./iconStyle";


export const finishes = [
  { id: "glass", name: "通透", tint: "#c5defb", strength: 67 },
  { id: "airy", name: "轻盈", tint: "#b0cff3", strength: 56 },
  { id: "light", name: "晨雾", tint: "#f7d9c5", strength: 74 },
  { id: "mint", name: "薄荷", tint: "#a9e6dd", strength: 71 },
  { id: "dark", name: "暮色", tint: "#819be7", strength: 79 },
  { id: "theme", name: "跟随主题", tint: "#c6b8db", strength: 100 },
] as const;

type Finish = typeof finishes[number]["id"];
// Artwork on the component itself. The Windows wallpaper remains visible around it.
export const pageBackdrops = {
  halo: {name:"光屿", url:"/backgrounds/halo.png"},
  daylight: { name: "拂晓", url: "/backgrounds/daylight.png" },
  night: { name: "星夜", url: "/backgrounds/night.png" },
} as const;
export type PageBackdrop = keyof typeof pageBackdrops;
export interface Appearance {
  mode: Finish;
  material?: "liquid" | "frosted";
  gap?: number;
  labelSize?: number;
  clockFace?: "regular" | "light" | "digital";
  strength: number;
  radius: number;
  tiles: boolean;
  icons?: IconStyles;
  labels: boolean;
  motion: boolean;
  backgrounds: Record<string, PageBackdrop>;
}
export const defaultAppearance: Appearance = {
  mode: "glass", strength: 67, radius: 18, labels: true, tiles: true, motion: true, backgrounds: {},
};

export function parseAppearance(raw: string | null): Appearance {
  if (!raw) return defaultAppearance;
  let data: Partial<Appearance> & { version?: number };
  if (raw.startsWith("{")) {
    try { data = JSON.parse(raw); } catch { return defaultAppearance; }
  } else {
    const legacy = finishes.find(item => item.id === raw);
    if (!legacy) return defaultAppearance;
    data = { mode: legacy.id };
  }
  const choice = finishes.find(item => item.id === data.mode) ?? finishes[0];
  const icons=readIconStyles(data.icons);
  const backgrounds = Object.fromEntries(Object.entries(data.backgrounds ?? {})
    .filter(([,key]) => Object.prototype.hasOwnProperty.call(pageBackdrops, key)));
  return {
    mode: choice.id,
    ...(data.material === "frosted" ? {material:"frosted" as const} : {}),
    ...(typeof data.gap === "number" && Number.isInteger(data.gap) && data.gap >= 2 && data.gap <= 18 ? {gap:data.gap} : {}),
    ...(typeof data.labelSize === "number" && Number.isInteger(data.labelSize) && data.labelSize >= 10 && data.labelSize <= 14 ? {labelSize:data.labelSize} : {}),
    ...(data.clockFace === "light" || data.clockFace === "digital" ? {clockFace:data.clockFace} : {}),
    strength: Number.isFinite(data.strength) ? Math.min(100, Math.max(48, data.strength!)) : choice.strength,
    radius: Number.isFinite(data.radius) ? Math.min(30, Math.max(6, data.radius!)) : defaultAppearance.radius,
    tiles: typeof data.tiles==="boolean" ? data.tiles : choice.id !== "airy",
    ...(Object.keys(icons).length ? {icons} : {}),
    labels: data.labels !== false,
    motion: data.motion !== false,
    backgrounds,
  };
}

export function useWorkbenchAppearance(scope: string) {
  const key = `yilian.desktop.appearance.${scope}`;
  const [appearance, setAppearance] = useState(() => parseAppearance(localStorage.getItem(key)));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setAppearance(parseAppearance(event.newValue));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  function save(value: Appearance) {
    localStorage.setItem(key, JSON.stringify({ ...value, version: 2 }));
    setAppearance(value);
  }
  return { appearance, save };
}

export function appearanceStyle(value: Appearance): CSSProperties {
  const finish = finishes.find(item => item.id === value.mode) ?? finishes[0];
  const scheme = value.mode === "mint" ? "light" : value.mode === "airy" ? "dark" : value.mode;
  const theme = scheme === "dark" || scheme === "light" ? {
    ...CYRENE_SEMANTIC_TOKENS[scheme],
    colorScheme: scheme,
    "--text-muted": "var(--text-secondary)",
    "--input-bg": "var(--surface-solid)",
  } : {};
  return {
    ...theme,
    "--dw-gap": value.gap && value.gap + "px",
    "--dw-label-size": (value.labelSize ?? 12) + "px",
    "--dw-clock-font": value.clockFace === "digital" ? '"Cascadia Mono", Consolas, monospace' : "inherit",
    "--dw-clock-weight": value.clockFace === "light" ? 300 : value.clockFace === "digital" ? 650 : 530,
    "--dw-glass-strength": value.strength + "%",
    "--liquid-density": (value.strength-48)/52,
    "--dw-tint-color": finish.tint,
    "--dw-card-radius": value.radius + "px",
  } as CSSProperties;
}
