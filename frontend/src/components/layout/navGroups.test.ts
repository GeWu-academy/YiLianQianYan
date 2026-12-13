import { describe, expect, it } from "vitest";
import { NAV_GROUPS } from "./navGroups";
import { searchDesktopApps } from "./desktopApps";
import { NAV_ENTRIES, orderNavigationEntries } from "./navRegistry";
describe("Desktop navigation groups", () => {
  it("keeps every current navigation route in one visual group", () => {
    const items = NAV_GROUPS.flatMap((group) => group.items);

    expect(items.map((item)=>item.to)).toEqual(["/chat","/connectors","/workspaces","/capabilities","/agents","/memory","/knowledge","/system","/logs","/settings","/account"]);

    expect(NAV_GROUPS.map((group) => group.label)).toEqual([
      "核心",
      "能力",
      "系统",
    ]);
  });

  it("keeps home first and preserves the remaining user navigation order", () => {
    const selected = ["capabilities", "workspaces", "chat", "connectors"].map(id => NAV_ENTRIES.find(entry => entry.id === id)!);
    expect(orderNavigationEntries(selected).map(entry => entry.id)).toEqual(["chat", "capabilities", "workspaces", "connectors"]);
    expect(selected.map(entry => entry.id)).toEqual(["capabilities", "workspaces", "chat", "connectors"]);
    expect(NAV_ENTRIES.find(entry => entry.id === "chat")).toMatchObject({label:"对话", workspaceIcon:"conversation"});
    expect(NAV_ENTRIES.find(entry => entry.id === "connectors")?.label).toBe("画布");
  });

  it("finds desktop applications by label and keyword and keeps navigation shortcuts", () => {
    expect(searchDesktopApps("帮助").map(app => app.to)).toContain("/more/manual");
    expect(searchDesktopApps("软件").map(app => app.to)).toContain("/software");
    expect(Object.fromEntries(NAV_ENTRIES.filter(entry => entry.shortcut).map(entry => [entry.shortcut, entry.to]))).toEqual({
      "Alt+1": "/chat", "Alt+2": "/connectors", "Alt+3": "/workspaces", "Alt+4": "/capabilities", "Ctrl+,": "/settings",
    });
  });
});
