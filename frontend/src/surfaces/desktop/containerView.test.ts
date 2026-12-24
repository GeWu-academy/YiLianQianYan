import {describe,it,expect} from "vitest";
import type {Card} from "./desktopWorkbenchApi";
import {containerApps,containerKey,containerTitle,matchingApps,readContainer,visibleAppCount} from "./containerView";
import {gridSlots} from "./workbenchGridDrop";

describe("application container preferences and desktop slots",()=>{
  const card:Card={id:"collection-1-work",kind:"grid",x:0,y:0,w:3,h:3,
    shortcuts:["code","idea","hidden"],shortcut_slots:{code:8,idea:1,hidden:4}};
  it("keeps each card independent even with punctuation in profile ids",()=>{
    expect(new Set([containerKey("user","one"),containerKey("user","two"),containerKey("user.one","two"),containerKey("user","one.two")]).size).toBe(4);
    expect(readContainer('{"name":"  编程  ","view":"icon"}',card.id)).toEqual({name:"编程",view:"icon"});
    expect(readContainer("not json",card.id)).toEqual({name:"工作工具",view:"grid"});
    expect(readContainer('{"view":"stale"}',card.id).view).toBe("grid");
    expect(containerTitle("collection-2-sample")).toBe("影音娱乐");
  });
  it("honours order, aliases, original names and unavailable items without replacing slot ids",()=>{
    const apps=containerApps(gridSlots(card),[
      {id:"code",title:"VS Code",status:"installed"},{id:"idea",title:"IDEA",status:"installed"},
    ],card,{labels:true,tiles:true,icons:{idea:{alias:"项目开发"}}});
    expect(apps.map(x=>x.index)).toEqual([1,4,8]);
    expect(apps[1].entry).toBeUndefined();
    expect(matchingApps(apps,"开发").map(x=>x.id)).toEqual(["idea"]);
    expect(matchingApps(apps," idea ")[0].shortcut).toMatchObject({kind:"application",resource_id:"idea"});
    expect(matchingApps(apps,"MISSING")).toEqual([]);
    expect(gridSlots(card)[8]).toBe("code");
  });
  it("requires genuine room for inline rows, leaving space for the disclosure when needed",()=>{
    expect(visibleAppCount(94,184,6)).toBe(0);
    expect(visibleAppCount(150,55,9)).toBe(0);
    expect(visibleAppCount(150,119,1)).toBe(1);
    expect(visibleAppCount(150,119,5)).toBe(1);
    expect(visibleAppCount(220,220,5)).toBe(5);
    for(let height=48;height<560;height+=3){
      const n=visibleAppCount(170,height,25);
      if(n>0)expect(66+36*n).toBeLessThanOrEqual(height);
    }
  });
});
