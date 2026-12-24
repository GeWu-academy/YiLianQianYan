import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "./presets";
import { normalizeStoredTheme, resolveColorScheme } from "./ThemeProvider";

describe("Cyrene appearance modes", () => {
  it("uses system mode for a new installation", () => {
    expect(DEFAULT_THEME.presetId).toBe("cyrene-ripple");
    expect(DEFAULT_THEME.mode).toBe("system");
    expect(DEFAULT_THEME.fontSize).toBe(18);
    expect(normalizeStoredTheme({presetId:"cyrene-ripple",fontSize:14}).fontSize).toBe(18);
    expect(normalizeStoredTheme({presetId:"custom",fontSize:14}).fontSize).toBe(14);
    expect(normalizeStoredTheme({presetId:"cyrene-ripple",fontSize:14,typeScaleVersion:2}).fontSize).toBe(14);
    expect(normalizeStoredTheme({ fontSize: 18 }).fontSize).toBe(18);
  });

  it.each([
    ["system", false, "light"],
    ["system", true, "dark"],
    ["light", true, "light"],
    ["dark", false, "dark"],
  ] as const)("resolves %s with systemDark=%s to %s", (mode, systemDark, expected) => {
    expect(resolveColorScheme(mode, systemDark)).toBe(expected);
  });

  it("preserves an explicit stored mode", () => {
    expect(normalizeStoredTheme({ mode: "dark" }).mode).toBe("dark");
  });

  it("keeps standard spacing for existing installations", () => {
    expect(DEFAULT_THEME.layoutDensity).toBe("standard");
    expect(normalizeStoredTheme({ fontSize: 17 })).toMatchObject({ fontSize: 17, layoutDensity: "standard" });
    expect(normalizeStoredTheme({ layoutDensity: "unknown" }).layoutDensity).toBe("standard");
  });

  it.each([12, 17, 20])("restores compact spacing at %ipx without changing the font size", (fontSize) => {
    const theme = normalizeStoredTheme({ layoutDensity: "compact", fontSize, mode: "dark" });
    expect(theme).toMatchObject({ layoutDensity: "compact", fontSize, mode: "dark" });
    expect(normalizeStoredTheme({ ...theme, layoutDensity: "standard" })).toMatchObject({
      layoutDensity: "standard", fontSize, mode: "dark",
    });
  });

  it("keeps the supported font range when loading saved appearance", () => {
    expect(normalizeStoredTheme({ fontSize: 12 }).fontSize).toBe(12);
    expect(normalizeStoredTheme({ fontSize: 20 }).fontSize).toBe(20);
    expect(normalizeStoredTheme({ fontSize: 30 }).fontSize).toBe(20);
    expect(normalizeStoredTheme({ fontSize: 8 }).fontSize).toBe(12);
  });

  it.each(["graphite-pro", "claude-dark", "terminal-green"])(
    "migrates legacy dark preset %s to dark",
    (presetId) => expect(normalizeStoredTheme({ presetId }).mode).toBe("dark"),
  );

  it("keeps an existing Cyrene installation visually light", () => {
    expect(normalizeStoredTheme({ presetId: "cyrene-ripple" }).mode).toBe("light");
  });

  it.each(["warm-local", "precision-neutral", "high-contrast", "custom", "missing"])(
    "normalizes legacy preset %s to system",
    (presetId) => expect(normalizeStoredTheme({ presetId }).mode).toBe("system"),
  );

  it("preserves background and surface controls while keeping brand colours", () => {
    const normalized = normalizeStoredTheme({
      presetId: "custom",
      bgMode: "image",
      bgImageKey: "background",
      blur: 22,
      panelOpacity: 0.91,
      fontSize: 18,
      customVars: { "--accent": "#123456" },
    });

    expect(normalized.bgMode).toBe("image");
    expect(normalized.bgImageKey).toBe("background");
    expect(normalized.blur).toBe(22);
    expect(normalized.panelOpacity).toBe(.91);
    expect(normalized.fontSize).toBe(18);
    expect(normalized.customVars).toEqual({});
  });
});
