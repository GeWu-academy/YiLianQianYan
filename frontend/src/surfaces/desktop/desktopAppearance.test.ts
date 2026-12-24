import { describe, expect, it } from "vitest";
import { appearanceStyle, parseAppearance } from "./desktopAppearance";

describe("desktop icon detail defaults", () => {
  it("enables liquid glass for existing palettes without replacing an explicit frosted choice",()=>{
    const previous={mode:"mint",strength:71,motion:false,radius:20,backgrounds:{work:"night"}};
    const legacy=parseAppearance(JSON.stringify(previous));
    expect(legacy.material??"liquid").toBe("liquid");
    expect(parseAppearance(JSON.stringify({...previous,material:"frosted"}))).toMatchObject({...previous,material:"frosted"});
    expect(appearanceStyle({...legacy,strength:48})).toMatchObject({"--liquid-density":0});
    expect(appearanceStyle({...legacy,strength:100})).toMatchObject({"--liquid-density":1});
  });

  it("preserves the density preset until the user sets a spacing", () => {
    const custom = parseAppearance(JSON.stringify({ version: 2, gap: 12 }));
    expect(appearanceStyle(custom)).toMatchObject({ "--dw-gap": "12px" });
    for (const value of [null, "glass", '{"gap":2.5}', '{"gap":300}']) {
      expect(parseAppearance(value).gap).toBeUndefined();
    }
  });

  it("shows a name under each icon for new profiles and legacy named themes", () => {
    for (const value of [null, "glass", "dark", "light", "theme"]) {
      expect(parseAppearance(value)).toMatchObject({ mode: value ?? "glass", labels: true, tiles: true });
    }
  });

  it("restores the airy preset without overriding explicit icon preferences or wallpapers", () => {
    expect(parseAppearance("airy")).toMatchObject({ mode: "airy", tiles: false, labels: true, strength: 56 });
    const saved = { mode: "airy", version: 2, labels: true, tiles: true, backgrounds: { notes: "night" } };
    expect(parseAppearance(JSON.stringify(saved))).toMatchObject({ labels: true, tiles: true, backgrounds: saved.backgrounds });
  });

  it("preserves both explicit background choices across theme versions", () => {
    const saved = { mode: "mint", strength: 73, radius: 20, motion: false, backgrounds: { evening: "night" } };
    const old = { ...saved, labels: true, tiles: true };
    expect(parseAppearance(JSON.stringify(old))).toEqual(old);
    expect(parseAppearance(JSON.stringify({ ...old, tiles: false }))).toEqual({ ...old, tiles: false });
    expect(parseAppearance(JSON.stringify({ ...old, version: 2 }))).toEqual(old);
  });
  it("keeps explicit hidden labels and typography while rejecting out-of-range sizes", () => {
    const saved = parseAppearance(JSON.stringify({version:2, labels:false, labelSize:14, clockFace:"digital"}));
    expect(saved.labels).toBe(false);
    expect(appearanceStyle(saved)).toMatchObject({"--dw-label-size":"14px","--dw-clock-weight":650});
    expect(appearanceStyle(parseAppearance('{"labelSize":35,"clockFace":"other"}'))).toMatchObject({"--dw-label-size":"12px","--dw-clock-weight":530});
  });
});
