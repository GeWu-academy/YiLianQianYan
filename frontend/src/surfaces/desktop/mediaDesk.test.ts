import {describe,expect,it} from "vitest";
import type {Card,Layout} from "./desktopWorkbenchApi";
import {allScenes,buildScene,collections,sceneForPage} from "./sceneLayout";
import {inShelf,replaceGames,switchGame} from "./gameShelfLayout";
import {placementError} from "./workbenchGrid";

const base:Layout={version:4,pages:[{id:"home",name:"我的桌面",cards:[],groups:[]}]};
describe("desktop media collections",()=>{
  it("adds all four new pages on their assigned monitor without changing existing layouts",()=>{
    let layout=base;
    for(const scene of collections){
      const next=buildScene(layout,19,scene,"display-a");
      const p=next.page;
      expect(p.monitor_id).toBe("display-a");
      expect(sceneForPage(p)).toBe(scene);
      expect(next.layout.pages.slice(0,-1)).toEqual(layout.pages);
      expect(p.cards).toHaveLength(scene.id==="apps"?4:0);
      for(const c of p.cards)expect(placementError(p,c,c,22)).toBeFalsy();
      layout=next.layout;
    }
    expect(base.pages.length).toBe(1);
    expect(new Set(allScenes.map(s=>s.id)).size).toBe(9);
  });
  it("keeps the dock, original cover bindings, icon identity and groups on changes",()=>{
    const {page}=buildScene(base,1,collections.find(s=>s.id==="arcade")!,null);
    const grouped:Card={id:"g",x:0,y:0,w:2,h:2,resource_id:"grp",group_id:"group",kind:"game"};
    page.cards.push(grouped);
    const games=replaceGames(page,["x","y","x"]);
    expect(games.cards.filter(inShelf)).toHaveLength(2);
    const [x,y]=games.cards.filter(inShelf);
    y.cover_id="cover-id";
    const changed=switchGame(games,y.id,-1);
    expect(changed.cards.filter(inShelf)).toEqual([y,x]);
    expect(games.cards.filter(inShelf)).toEqual([x,y]);
    const update=replaceGames(changed,["y","z"]);
    expect(update.cards.filter(inShelf)[0]).toEqual(y);
    expect(update.cards).toContain(grouped);
    for(const card of update.cards)expect(placementError(update,card,card,22)).toBeFalsy();
    expect(replaceGames(update,[])).toEqual(page);
    expect(switchGame(update,"missing",1)).toBe(update);
  });
});
