import {describe,it,expect} from "vitest";
import {glassTone,preferredSide,positionPreset} from "./deskPlacement";
import {buildScene,entertainment,focus,routine} from "./sceneLayout";
import type {Layout} from "./desktopWorkbenchApi";
import {columns,rows} from "./glassOptics";
import {placementError} from "./workbenchGrid";

const layout:Layout={version:4,pages:[{id:"home",name:"原布局",groups:[],cards:[]}]};
const screen={width:1386,height:790,gap:6,icons:[]};
function field(right:boolean){
  const value=new Uint8Array(columns*rows*3);
  for(let y=0;y<rows;y++)for(let x=0;x<columns;x++){
    const i=(y*columns+x)*3;
    value.fill((x>=columns/2)===right&&(x+y)%2?255:20,i,i+3);
  }
  return value;
}
describe("Explorer-backed arrangements",()=>{
  it("avoids visual detail and prioritizes authorized icon bounds",()=>{
    expect(preferredSide(screen,field(true))).toBe("left");
    expect(preferredSide(screen,field(false))).toBe("right");
    expect(preferredSide({...screen,icons:[{x:107,y:380,width:64,height:64}]},field(true))).toBe("right");
    expect(preferredSide(screen,undefined)).toBe("right");
    expect(glassTone(field(true))).toBe("night");
    expect(glassTone(field(true).fill(242))).toBe("daylight");
  });
  it("uses one stable desktop palette even when the light and dark halves trade sides",()=>{
    const split=(reverse:boolean)=>{
      const pixels=new Uint8Array(columns*rows*3);
      for(let y=0;y<rows;y++)for(let x=0;x<columns;x++){
        const i=(y*columns+x)*3;
        pixels.fill((x<columns/2)===reverse?241:27,i,i+3);
      }
      return pixels;
    };
    expect(glassTone(split(false))).toBe("night");
    expect(glassTone(split(true))).toBe("night");
    expect(glassTone(undefined)).toBeUndefined();
  });
  it("shifts pristine groups together, leaves custom positions alone and keeps only one clock",()=>{
    for(const preset of [focus,routine,entertainment]){
      const {page,layout:next}=buildScene(layout,1,preset,"host");
      expect(next.pages[0]).toBe(layout.pages[0]);
      expect(page.cover_id).toBeUndefined();
      expect(page.cards.filter(c=>c.kind==="clock")).toHaveLength(preset===routine?1:0);
      if(preset===focus)expect(page.cards.map(c=>c.kind)).toEqual(["agenda"]);
      const left=positionPreset(page,"left");
      if(preset!==entertainment)expect(left.cards[0].x).toBe(1);
      for(const c of left.cards)expect(placementError(left,c,c,22)).toBeFalsy();
      const custom={...page,cards:page.cards.map(c=>({...c,y:c.y+1}))};
      expect(positionPreset(custom,"left")).toBe(custom);
    }
  });
});
