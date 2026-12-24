import {describe,it,expect} from "vitest";
import {sourceBox,silhouette,trimFrame} from "./petShape";

function png(alpha:number[]){
  return new Uint8ClampedArray(alpha.flatMap(v=>[128,58,124,v]));
}
describe("desktop pet alpha mask",()=>{
  it("preserves transparent gaps both inside and outside the silhouette",()=>{
    const pixels=png([0,0,0,0,0,0,255,255,12,0,0,64,3,255,0,0,0,0,0,0]);
    expect(trimFrame(pixels,5,4)).toEqual({left:1,top:1,width:3,height:2});
    expect(silhouette(pixels,5,4)).toEqual([[1,1,4],[2,1,2],[2,3,4]]);
    expect(silhouette(png([0,0,255,255]),2,2)).toEqual([[1,0,2]]);
    expect(()=>trimFrame(png([0,0,0,0]),2,2)).toThrow(/全透明/);
  });
  it("crops from the head, preserves aspect ratio and centers each pose",()=>{
    for(const pose of ["full","half","head"] as const){
      const box=sourceBox(250,1000,pose,116,150);
      expect(box.width/box.height).toBeCloseTo(250/box.cropHeight);
      expect(box.x*2+box.width).toBeCloseTo(116);
      expect(box.y*2+box.height).toBeCloseTo(150);
      expect(box.cropHeight).toBe({full:1000,half:620,head:380}[pose]);
    }
  });
});