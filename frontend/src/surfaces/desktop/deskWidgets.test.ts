import {it,describe,expect} from "vitest";
import type {DesktopPage} from "./desktopWorkbenchApi";
import {addWidget,calendarSize,monthOnly,sameWidget} from "./deskWidgets";
import {commitScreenPlacement,mediaOwnerId,mediaSizeIssue,placementError} from "./workbenchGrid";
import {arrangeSurface} from "./surfaceIcons";
import {portableLayout} from "./WorkbenchLibraryDialog";
import {shelfEntries} from "./gameShelfLayout";

const empty:DesktopPage={id:"personal",name:"学习",groups:[],cards:[]};
describe("independent widgets on an existing desktop",()=>{
  it("places every ordering without collisions or rewriting existing cards",()=>{
    const original=addWidget(empty,"clock",22,{x:0,y:0});
    const kinds=["game_shelf","app_container","photo_wall","music_visualizer"] as const;
    function testOrder(page:DesktopPage,remaining:readonly (typeof kinds)[number][]){
      if(!remaining.length){
        expect(page.id).toBe(original.id);
        expect(page.cards).toHaveLength(5);
        expect(page.cards[0]).toEqual(original.cards[0]);
        for(const card of page.cards)expect(placementError(page,card,card,22)).toBe("");
        return;
      }
      for(const kind of remaining)testOrder(addWidget(page,kind,22),remaining.filter(item=>item!==kind));
    }
    testOrder(original,kinds);
    expect(original.cards).toHaveLength(1);
  });
  it("supports duplicate components with separate identities and preserves media on move",()=>{
    for(const kind of ["photo_wall","music_visualizer","app_container","game_shelf"] as const){
      const page=addWidget(addWidget(empty,kind,22),kind,22);
      const [a,b]=page.cards;
      expect(mediaOwnerId(a)).not.toEqual(mediaOwnerId(b));
      if(kind==="app_container")expect(a.id.startsWith("collection-")).toBe(true);
      const next=commitScreenPlacement(page,{...a,x:0,y:18},22)!;
      expect(mediaOwnerId(next.cards[0])).toEqual(mediaOwnerId(a));
      expect(next.cards[1]).toEqual(b);
    }
  });
  it("copies an existing shelf once without linking or suppressing desktop icons",()=>{
    const cards=Array.from({length:40},(_,i)=>({kind:"game" as const,id:"g"+i,resource_id:"item"+i,x:i%20,y:Math.floor(i/20),w:1,h:1}));
    const source={...empty,id:"studio-arcade-1",cards};
    const home={...empty,cards:[{...cards[0],id:"win-item0"}]};
    const page=addWidget(home,"game_shelf",22,undefined,[home,source]);
    const shelf=page.cards[1];
    expect(shelf.shortcuts).toEqual(cards.map(c=>c.resource_id));
    expect(shelfEntries(shelf)).toHaveLength(40);
    const resized=commitScreenPlacement(page,{...shelf,w:5,h:4},22)!;
    expect(resized.cards[1].shortcuts).toEqual(shelf.shortcuts);
    const portable=portableLayout({version:5,pages:[resized]});
    expect(portable.pages[0].cards[1]).toMatchObject({kind:"game_shelf",w:5,h:4});
    expect(JSON.stringify(portable)).not.toContain("shortcuts");
    const again=addWidget(resized,"game_shelf",22,undefined,[resized,source]);
    expect(again.cards[2].shortcuts).toBeUndefined();
    const arranged=arrangeSurface({version:5,pages:[again]},home.id,[{id:"item0",title:"原图标",status:""}],22,11,[]);
    expect(arranged.pages[0].cards[0]).toEqual(home.cards[0]);
    expect(source.cards).toHaveLength(40);
  });
  it("rejects unreadable widget sizes and finds free space on a crowded desktop",()=>{
    const panel=addWidget(empty,"game_shelf",22).cards[0];
    expect(mediaSizeIssue({...panel,w:4},22)).toContain("游戏架");
    expect(mediaSizeIssue({...panel,w:4},4)).toBe("");
    const full={...empty,cards:[{...panel,x:0,y:0,w:12,h:11},{...panel,x:12,y:0,w:10,h:11,id:"other"}]};
    const page=addWidget(full,"photo_wall",22);
    expect(page.cards[2].y).toBeGreaterThanOrEqual(11);
    expect(page.cards.slice(0,2)).toEqual(full.cards);
  });
});

describe("desktop widget choices",()=>{
  it("adds a linked clock, month and task list without switching desktop pages",()=>{
    const page=addWidget(empty,"calendarAgenda",22);
    expect(page.id).toBe(empty.id);
    expect(page.cards.map(c=>c.kind)).toEqual(["clock","agenda"]);
    const [left,right]=page.cards;
    expect(calendarSize(left)).toBe(true);
    expect([left.x+left.w,left.y,left.h]).toEqual([right.x,right.y,right.h]);
    expect(addWidget(page,"calendarAgenda",22)).toBe(page);
    expect(empty.cards).toEqual([]);
  });
  it("allows single widgets in any order and preserves the original clock",()=>{
    const time=addWidget(empty,"clock",22);
    const calendar=addWidget(time,"calendar",22);
    expect(calendar.cards.filter(monthOnly)).toHaveLength(1);
    expect(sameWidget(calendar.cards[0],calendar.cards[1])).toBe(false);
    const result=addWidget(calendar,"agenda",22);
    expect(result.cards).toHaveLength(3);
    expect(result.cards[0]).toEqual(time.cards[0]);
    expect(addWidget(result,"agenda",22)).toBe(result);
    for(const c of result.cards)expect(placementError(result,c,c,22)).toBeFalsy();
  });
  it("upgrades an existing small clock, preserves other cards, and respects narrow projections",()=>{
    const page=addWidget(addWidget(empty,"agenda",8),"clock",8);
    const result=addWidget(page,"clockCalendar",8);
    expect(result.cards).toHaveLength(2);
    expect(result.cards[1].id).toBe(page.cards[1].id);
    expect(calendarSize(result.cards[1])).toBe(true);
    expect(result.cards[0]).toEqual(page.cards[0]);
    for(const c of result.cards)expect(placementError(result,c,c,8)).toBeFalsy();
  });
});
