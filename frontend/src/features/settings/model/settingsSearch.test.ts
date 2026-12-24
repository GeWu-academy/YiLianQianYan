import { describe, expect, it } from "vitest";
import { matchingSettings } from "./settingsSearch";

describe("settings search", () => {
  it("finds the Windows login switch by its label and common search terms", () => {
    for (const term of ["开机自启动", "开机启动", "开机自动启动", "登录启动", "Windows 自启动"]) {
      expect(matchingSettings(term).map(item => item.id)).toContain("autostart");
    }
  });

  it("finds settings using ordinary words as well as their names", () => {
    expect(matchingSettings("读给我听").map(item => item.id)).toContain("tts");
    expect(matchingSettings("工作空间").map(item => item.id)).toContain("spaces");
    expect(matchingSettings("夜间").map(item => item.id)).toContain("appearance");
    expect(matchingSettings("紧凑 布局密度").map(item => item.id)).toContain("appearance");
    expect(matchingSettings("字号 行距").map(item => item.id)).toContain("appearance");
    expect(matchingSettings("  API key ").map(item => item.id)).toContain("model");
    expect(matchingSettings("未存在的设置项")).toEqual([]);
  });
});
