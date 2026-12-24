import {describe,expect,it} from "vitest";
import {buildScene,compactScene,indexDays,monthCells,sceneForPage,scenes,stepMonth} from "./sceneLayout";
import {placementError} from "./workbenchGrid";
import type {Layout,AgendaRow} from "./desktopWorkbenchApi";

describe("desktop scenes",()=>{
  it("adds a separate monitor page without writing private titles, moving existing items or overlapping cells",()=>{
    const base:Layout={version:3,pages:[{id:"other",name:"桌面",cards:[{id:"old",kind:"clock",x:4,y:7,w:2,h:2}],groups:[]}]};
    const before=JSON.stringify(base);
    for(const scene of scenes){
      const {layout,page}=buildScene(base,5,scene,"primary");
      expect(layout.pages[0]).toEqual(base.pages[0]);
      expect(page.monitor_id).toBe("primary");
      expect(sceneForPage(page)).toBe(scene);
      expect(page.cards.map(c=>c.kind)).toEqual(["clock","agenda","grid"]);
      for(const columns of [4,5,7,8,9,10,16,22]){
        const cards=compactScene(page,page.cards,columns)??page.cards;
        for(const card of cards){
          expect(card.x+card.w).toBeLessThanOrEqual(columns);
          expect(card.y+card.h).toBeLessThanOrEqual(11);
          expect(placementError({...page,cards},card,card,columns)).toBeFalsy();
        }
      }
      const changed=page.cards.map(c=>({...c,y:c.y+1}));
      expect(compactScene(page,changed,6)).toBeUndefined();
      expect(page.cards.every(c=>!c.resource_id)).toBe(true);
    }
    expect(JSON.stringify(base)).toBe(before);
  });
  it("links scheduled days and deadlines, counts coincident dates once and handles leap years",()=>{
    const day="2028-02-29",later="2028-03-01";
    const row:AgendaRow={id:"a",title:"提交报告",date:day,deadline:day,start:null,before:false,deadline_only:true,minutes:0};
    const map=indexDays({revision:0,date:day,done:0,today:[row],upcoming:[{...row,id:"b",deadline:later,deadline_only:false,minutes:30}]});
    expect(map.get(day)?.map(t=>t.id)).toEqual(["a","b"]);
    expect(map.get(later)?.map(t=>t.id)).toEqual(["b"]);
    // A pure deadline has no second marker on a stale planning date.
    const unscheduled=indexDays({revision:0,date:day,done:0,today:[],upcoming:[{...row,id:"c",deadline:later}]});
    expect(unscheduled.get(day)).toBeUndefined();
    expect(unscheduled.get(later)?.map(t=>t.id)).toEqual(["c"]);
    expect(monthCells("2028-02").filter(Boolean)).toHaveLength(29);
    expect(monthCells("2026-12")[1]).toBe("2026-12-01");
    expect(stepMonth("2026-12",1)).toBe("2027-01");
    expect(stepMonth("2027-01",-1)).toBe("2026-12");
  });
});
