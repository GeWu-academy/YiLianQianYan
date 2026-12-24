import {describe,it,expect} from "vitest";
import type {Card,DesktopPage} from "./desktopWorkbenchApi";
import {gameRoomShelf,initialFavorites,orderGames,readLibrary} from "./gameLibrary";
import {arrangeSurface} from "./surfaceIcons";

const cards:Card[]=["a","b","c","d","e"].map((id,x)=>({id,kind:"game",resource_id:id,x,y:0,w:1,h:2}));
const shelf:DesktopPage={id:"studio-arcade-4",name:"游戏架",groups:[],cards};
const room:DesktopPage={...shelf,id:"custom",name:"游戏",cards:[{...cards[2],id:"win-c"}]};
const results=(input:Card[])=>input.map(c=>c.id).join("");
describe("personal game library",()=>{
  it("links the user's game layout and preserves the same game pinned on another page",()=>{
    expect(gameRoomShelf(room,[room,shelf])).toBe(shelf);
    const layout=arrangeSurface({version:4,pages:[room,shelf]},room.id,[{id:"c",title:"C",status:"桌面"}],22,11,[]);
    expect(layout.pages[0].cards[0].id).toBe("win-c");
    expect(results(orderGames(cards,readLibrary(null),initialFavorites(layout.pages)))).toBe("cabde");
    expect(gameRoomShelf({...room,name:"归档"},[room,shelf])).toBeUndefined();
    expect(gameRoomShelf({...room,cards:[...room.cards,{...cards[0],kind:"agenda"}]},[room,shelf])).toBeUndefined();
  });
  it("puts stars before frequent, breaks ties by recent success and preserves manual coordinates",()=>{
    const stats=readLibrary(JSON.stringify({items:{
      c:{count:5,last:10},d:{count:5,last:15},b:{count:0,last:0,pinned:true},a:{count:1,last:100},
    }}));
    expect(results(orderGames(cards,stats,new Set()))).toBe("bdcae");
    expect(results(orderGames(cards,{...stats,manual:true},new Set()))).toBe("bacde");
    expect(results(orderGames(cards,stats,new Set(),new Set(["a","b","c","e"])))).toBe("bcaed");
    expect(results(cards)).toBe("abcde");
  });
  it("uses actual Steam minutes, recent play, local launches and stars without changing manual order",()=>{
    const stats=readLibrary(JSON.stringify({items:{d:{count:3,last:10},c:{count:0,last:0,pinned:true}}}));
    const usage=new Map(cards.map(({id},i)=>[id,{id,title:id,status:"",playtime:{minutes:[600,120,0,0,500][i],recent:i===4?90:0,last:0}}]));
    expect(results(orderGames(cards,stats,new Set(),usage))).toBe("ceadb");
    expect(results(orderGames(cards,{...stats,manual:true},new Set(),usage))).toBe("cabde");
    expect(results(cards)).toBe("abcde");
  });
  it("keeps a single curated game page and never auto-creates overflow pages",()=>{
    const solo={...shelf,name:"游戏",cards:[...cards,{...cards[0],id:"rail",kind:"application" as const}]};
    const pages=[{...room,id:"studio-halo-x",name:"日常"},solo,{id:"blank-x",name:"空白",cards:[],groups:[]}];
    expect(gameRoomShelf(solo,pages)).toBe(solo);
    const entries=Array.from({length:600},(_,i)=>({id:"extra-"+i,title:"app",status:""}));
    const layout=arrangeSurface({version:4,pages},pages[0].id,entries,22,11,[]);
    expect(layout.pages).toEqual(pages);
    expect(layout.pages[2].cards).toHaveLength(0);
  });
  it("has a stable first run with missing or damaged activity records",()=>{
    expect(results(orderGames(cards,readLibrary("invalid"),new Set()))).toBe("abcde");
  });
});
