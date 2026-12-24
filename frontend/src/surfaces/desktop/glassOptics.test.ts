import {expect,it} from "vitest";
import {columns,coverCrop,refract,rows} from "./glassOptics";

it("crops the wallpaper around its centre on portrait and wide desktops",()=>{
  expect(coverCrop(1600,900,1)).toEqual({x:350,y:0,w:900,h:900});
  expect(coverCrop(900,1600,2)).toEqual({x:0,y:575,w:900,h:450});
});
it("samples the matching part of the wallpaper and bends colour near the rim",()=>{
  const field=Uint8Array.from({length:columns*rows*3},(_,i)=>2*(Math.floor(i/3)%columns));
  const image={width:64,height:64,data:new Uint8ClampedArray(64*64*4)} as ImageData;
  const draw=(x:number)=>refract(field,{x,y:8,width:64,height:64,radius:16},{width:240,height:80},image);
  const channel=(x:number,c=0)=>image.data[(32*64+x)*4+c];
  expect(draw(120)).toBeGreaterThan(draw(0));
  expect(channel(32)).toBeCloseTo(32,-1);
  expect(channel(32,3)).toBeLessThan(60);
  expect(channel(1,3)).toBeGreaterThan(170);
  expect(channel(1)).toBeGreaterThan(channel(8));
  expect(draw(-30)).toBeLessThan(draw(224));
});
