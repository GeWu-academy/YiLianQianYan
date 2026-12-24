import { describe, expect, it, beforeEach } from "vitest";
import { paletteView, type CommandItem } from "./commandModel";
import { DESKTOP_APPS } from "../layout/desktopApps";
import { defaultPreferences } from "../system/productPreferences";
import { getPaletteResults, getRecentCommandIds, saveRecentCommandId } from "./CommandPalette";

describe("CommandPalette desktop search", () => {
  it("finds object titles without surfacing hidden modules or private recent IDs",()=>{
    const rows=[{id:"local-a",appId:"capabilities",title:"Good-Story",local:true,keywords:["写作"],icon:null,to:"/capabilities?category=skill&skill=good-story",group:"技能"}];
    const prefs=defaultPreferences();
    expect(getPaletteResults(prefs,"GOOD-story",[],rows)[0]?.id).toBe("local-a");
    expect(getPaletteResults(prefs,"",["local-a"],rows).some(row=>row.id==="local-a")).toBe(false);
    prefs.enabled_modules=prefs.enabled_modules.filter(id=>id!=="capabilities");
    expect(getPaletteResults(prefs,"Good-story",[],rows)).toEqual([]);
  });
  it("lists each desktop destination once, including the extra applications", () => {
    const results = getPaletteResults(defaultPreferences(), "", []);
    const routes = results.flatMap(item => "to" in item ? [item.to] : []);
    expect(new Set(routes).size).toBe(routes.length);
    expect(routes).toEqual(expect.arrayContaining(DESKTOP_APPS.map(app => app.to)));
    expect(routes).toContain("/desktop");
    expect(routes).toContain("/settings?section=permissions");
  });

  it("ranks labels ahead of partial matches and supports names, aliases and shortcuts", () => {
    const first = (query: string) => getPaletteResults(defaultPreferences(), query, [])[0];
    expect(first("  设置 ")).toMatchObject({ to: "/settings" });
    expect(first("  微信  渠道  ")).toMatchObject({ to: "/software/channels" });
    expect(first("aLt+2")).toMatchObject({ to: "/connectors", shortcut: "Alt+2" });
    expect(first("新建对话")).toMatchObject({ to: "/chat" });
    expect(first("定时任务")).toMatchObject({ to: "/automations" });
    expect(first("帮助")).toMatchObject({ to: "/more/manual" });
    expect(first("夜间")).toMatchObject({ mode: "dark" });
    expect(first("没有这样的应用")).toBeUndefined();
  });

  it("maps older duplicate actions into the most recent matching destination", () => {
    const recent = ["action-approvals", "nav-chat", "action-connectors", "action-new-chat", "obsolete"];
    const results = getPaletteResults(defaultPreferences(), "", recent);
    expect(results.filter(item => item.group === "最近使用").map(item => item.id))
      .toEqual(["nav-approvals", "nav-chat", "nav-connectors"]);
    expect(results.filter(item => item.id === "nav-chat")).toHaveLength(1);
  });

  it("respects hidden navigation and disabled modules, keeping mandatory approval access", () => {
    const preferences = defaultPreferences();
    preferences.navigation.find(item => item.id === "memory")!.visible = false;
    preferences.enabled_modules = preferences.enabled_modules.filter(id => !["monitoring", "capabilities"].includes(id));
    const recent = ["nav-memory", "nav-system", "nav-capabilities", "action-approvals"];
    const results = getPaletteResults(preferences, "", recent);
    expect(results[0]).toMatchObject({ to: "/system?card=approvals" });
    expect(results.map(item => item.id)).not.toContain("nav-memory");
    expect(results.map(item => item.id)).not.toContain("nav-system");
    expect(results.map(item => item.id)).not.toContain("nav-capabilities");
    expect(getPaletteResults(preferences, "记忆", recent)).toHaveLength(0);
    expect(getPaletteResults(preferences, "Alt+4", recent)).toHaveLength(0);
  });
});

describe("finding recent work and message content", () => {
  function result(id: string, appId:string, updatedAt?:number, waiting=false):CommandItem {
    return {id,title:id,group:appId,icon:null,appId,local:true,to:"/"+id,keywords:[],updatedAt,waiting};
  }
  const rows=[result("草稿","chat",2),result("待审批","chat",1,true),result("报告","workspaces",5),result("写作","capabilities")];
  it("keeps pending work out of resume, follows desktop favorites and omits duplicate commands", () => {
    const view=paletteView(defaultPreferences(),"all","",rows,[],["nav-chat"],["knowledge","chat"]);
    expect(view.slice(0,5).map(r=>r.id)).toEqual(["待审批","报告","草稿","nav-knowledge","nav-chat"]);
    expect(new Set(view.map(r=>r.id)).size).toBe(view.length);
    expect(view.some(r=>r.id==="写作")).toBe(false);
    expect(paletteView(defaultPreferences(),"recent","",rows,[],[],[]).map(r=>r.id)).toEqual(["报告","草稿","待审批"]);
  });
  it("uses message hits only in chat and combined scopes and respects disabled navigation", () => {
    const prefs=defaultPreferences();
    const hits=[result("片段","chat",3)];
    expect(paletteView(prefs,"chat","报告",rows,hits,[],[]).map(r=>r.id)).toEqual(["片段"]);
    expect(paletteView(prefs,"workspaces","报告",rows,hits,[],[]).map(r=>r.id)).toEqual(["报告"]);
    expect(paletteView(prefs,"capabilities","写作",rows,hits,[],[]).map(r=>r.id)).toEqual(["写作"]);
    prefs.navigation.find(row=>row.id==="chat")!.visible=false;
    expect(paletteView(prefs,"all","报告",rows,hits,[],[]).map(r=>r.id)).not.toContain("片段");
    expect(paletteView(prefs,"all","",rows,hits,[],["chat"]).some(row=>row.appId==="chat")).toBe(false);
  });
  it("directs an installation request to the skills screen without doing the installation", () => {
    expect(getPaletteResults(defaultPreferences(),"安装技能",[])[0]).toMatchObject({to:"/capabilities?category=skill"});
  });
});

describe("CommandPalette localStorage resilience", () => {
  const KEY = "cyrene_recent_commands";
  let storage: Record<string, string> = {};

  beforeEach(() => {
    storage = {};
    const mockLocalStorage = {
      getItem: (k: string) => storage[k] ?? null,
      setItem: (k: string, v: string) => {
        storage[k] = v;
      },
      removeItem: (k: string) => {
        delete storage[k];
      },
      clear: () => {
        storage = {};
      },
    };
    Object.defineProperty(globalThis, "localStorage", {
      value: mockLocalStorage,
      writable: true,
      configurable: true,
    });
  });

  it("handles corrupted non-array json such as '{}' without crashing", () => {
    storage[KEY] = "{}";
    const ids = getRecentCommandIds();
    expect(ids).toEqual([]);
    expect(() => ids.includes("test")).not.toThrow();
  });

  it("handles non-string array entries such as '[1, 2, null, true]'", () => {
    storage[KEY] = JSON.stringify([1, "valid-cmd", null, true, "second-cmd"]);
    const ids = getRecentCommandIds();
    expect(ids).toEqual(["valid-cmd", "second-cmd"]);
  });

  it("handles invalid json gracefully", () => {
    storage[KEY] = "{invalid:json}";
    const ids = getRecentCommandIds();
    expect(ids).toEqual([]);
  });

  it("saves and limits recent command IDs properly", () => {
    saveRecentCommandId("cmd-1");
    saveRecentCommandId("cmd-2");
    saveRecentCommandId("cmd-3");
    saveRecentCommandId("cmd-4");
    saveRecentCommandId("cmd-5");
    saveRecentCommandId("cmd-6");

    const ids = getRecentCommandIds();
    expect(ids.length).toBe(5);
    expect(ids[0]).toBe("cmd-6");
  });

  it("ignores non-string or empty id inputs when saving", () => {
    // @ts-expect-error testing runtime bad input
    saveRecentCommandId(null);
    // @ts-expect-error testing runtime bad input
    saveRecentCommandId(123);
    saveRecentCommandId("");
    expect(getRecentCommandIds()).toEqual([]);
  });
});
