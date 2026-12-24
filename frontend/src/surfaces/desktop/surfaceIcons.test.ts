import { describe, expect, it } from "vitest";
import type { Layout } from "./desktopWorkbenchApi";
import { arrangeSurface, bindings, removeIcon, type SurfaceIcon } from "./surfaceIcons";
import { DESKTOP_COLUMNS, DESKTOP_ROWS, desktopTracks } from "./workbenchGrid";

const base: Layout = { version: 4, pages: [{
  id:"home", name:"首页", groups:[], cards:[
    {id:"clock",kind:"clock",x:2,y:0,w:2,h:2},
    {id:"dock",kind:"grid",x:0,y:3,w:4,h:1,shortcuts:["app","note"],shortcut_slots:{app:1,note:3}},
  ],
}] };
const entry = (id:string, steam=false):SurfaceIcon => ({id,steam,title:id,status:"桌面"});

describe("Windows desktop arrangement", () => {
  it("fits 22 by 11 square tracks without clipping the last row", () => {
    for (const [width,height] of [[1460,832],[1844,1048],[1204,688],[3364,1408],[884,608]]) {
      for (const requested of [5,6,12]) {
        const {cell,gap}=desktopTracks(width,height,requested);
        expect(cell*22+gap*21).toBeLessThanOrEqual(width);
        expect(cell*11+gap*10).toBeLessThanOrEqual(height);
        expect(Math.min(width-cell*22-gap*21,height-cell*11-gap*10)).toBeLessThan(0.35);
      }
    }
    const blank:Layout={version:4,pages:[{id:"home",name:"首页",cards:[],groups:[]}]};
    const result=arrangeSurface(blank,"home",Array.from({length:243},(_,i)=>entry("file"+i)),DESKTOP_COLUMNS,DESKTOP_ROWS,[]);
    expect(result.pages.map(p=>p.cards.length)).toEqual([242,1]);
    expect(result.pages[0].cards[241]).toMatchObject({x:21,y:10});
    expect(result.pages[1].cards[0]).toMatchObject({x:0,y:0});
    expect(desktopTracks(132, 530, 5, true)).toMatchObject({columns:2,preview:true});
    expect(desktopTracks(1460,832,6)).toMatchObject({columns:22,preview:false});
    expect(desktopTracks(1460,832,18).gap).toBe(18);
  });
  it("keeps manually placed widgets and existing shortcuts, and gives games two rows", () => {
    const data = [entry("app"),entry("game",true),entry("file")];
    const next = arrangeSurface(base,"home",data,4,4,[]);
    expect(next.pages[0].cards.slice(0,2)).toEqual(base.pages[0].cards);
    expect(next.pages[0].cards.slice(2)).toMatchObject([
      {resource_id:"file",x:0,y:0,w:1,h:1},
      {resource_id:"game",kind:"game",x:0,y:1,w:1,h:2},
    ]);
    expect(arrangeSurface(next,"home",data,4,4,[])).toEqual(next);
  });

  it("creates pages for overflow and skips removed icons on refresh", () => {
    const icons=Array.from({length:90},(_,i)=>entry("icon-"+i,i%4===0));
    const next=arrangeSurface(base,"home",icons,4,4,["icon-0"]);
    expect(next.pages.length).toBeGreaterThan(1);
    expect(bindings(next).size).toBe(91);
    expect(bindings(next).has("icon-0")).toBe(false);
    for (const page of next.pages) {
      const cells = new Set<string>();
      for (const card of page.cards) {
        for(let x=card.x;x<card.x+card.w;x++) for(let y=card.y;y<card.y+card.h;y++) {
          expect(x<4 && y<4 && !cells.has(x+"-"+y)).toBe(true);
          cells.add(x+"-"+y);
        }
      }
    }
  });

  it("gives an explicit container priority over an imported tile and ignores repeated rows",()=>{
    const layout:Layout={version:4,pages:[{...base.pages[0],cards:[
      ...base.pages[0].cards,
      {id:"win-app",resource_id:"app",kind:"application",x:0,y:1,w:1,h:1},
      {id:"win-file",resource_id:"file",kind:"application",x:1,y:2,w:1,h:1},
      {id:"win-old",resource_id:"old",kind:"application",x:2,y:2,w:1,h:1},
    ]}]};
    const next=arrangeSurface(layout,"home",[entry("app"),entry("file"),entry("added"),entry("added")],12,6,[]);
    expect(next.pages[0].cards.map(c=>c.id)).toEqual(["clock","dock","win-file","win-added"]);
    expect(next.pages[0].cards[2]).toMatchObject({x:1,y:2});
    expect(next.pages[0].cards[1]).toEqual(base.pages[0].cards[1]);
    expect(layout.pages[0].cards).toHaveLength(5);
  });

  it("removes only the selected icon and never shifts its neighbors", () => {
    const next=removeIcon(base,"home","dock","app");
    expect(next.pages[0].cards[1]).toMatchObject({shortcuts:["note"],shortcut_slots:{note:3}});
    expect(base.pages[0].cards[1].shortcuts).toEqual(["app","note"]);
    expect(removeIcon(next,"home","clock")).toEqual(next);
  });
});
