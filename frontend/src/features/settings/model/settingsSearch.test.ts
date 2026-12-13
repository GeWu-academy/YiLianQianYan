import { describe, expect, it } from "vitest";
import { matchingSettings } from "./settingsSearch";

describe("settings search", () => {
  it("finds settings using ordinary words as well as their names", () => {
    expect(matchingSettings("读给我听").map(item => item.id)).toContain("tts");
    expect(matchingSettings("工作空间").map(item => item.id)).toContain("spaces");
    expect(matchingSettings("夜间").map(item => item.id)).toContain("appearance");
    expect(matchingSettings("  API key ").map(item => item.id)).toContain("model");
    expect(matchingSettings("未存在的设置项")).toEqual([]);
  });
});
