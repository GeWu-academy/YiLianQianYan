import {describe,expect,it} from "vitest";
import {motionLimit,motionWallKey,readWall,wallState} from "./motionWallModel";

describe("per-page wallpaper modes",()=>{
  it("leaves the home desktop uncovered and distinguishes page and profile IDs",()=>{
    expect(motionWallKey("east","work")).not.toBe(motionWallKey("west","work"));
    expect(motionWallKey("a.b","c")).not.toBe(motionWallKey("a","b.c"));
    for(const mode of ["flow","system","scene"] as const){
      expect(wallState(undefined,{mode,paused:false,color:"ice"},"halo",true))
        .toMatchObject({animated:false,playing:false,follow:false,backdrop:undefined});
    }
  });
  it("uses animation by default only on new music pages",()=>{
    const music="studio-music-52";
    expect(readWall(null,music).mode).toBe("flow");
    expect(readWall('{"mode":"scene"}',music).mode).toBe("scene");
    expect(readWall(null,"studio-night-42").mode).toBe("system");
    expect(readWall('{"mode":"unrecognized","color":"sun"}',"studio-apps-1"))
      .toEqual({mode:"system",color:"ice",paused:false});
  });
  it("keeps the saved wallpaper available when switching back to the scene",()=>{
    const base=readWall('{"mode":"scene"}',"studio-album-1");
    expect(wallState("p",base,"night",true).backdrop).toBe("night");
    expect(wallState("p",{...base,mode:"system"},"night",true))
      .toMatchObject({follow:true,animated:false,playing:false,backdrop:undefined});
    expect(wallState("p",{...base,mode:"flow"},"night",true))
      .toMatchObject({follow:false,animated:true,playing:true,backdrop:undefined});
  });
  it("holds the effect under battery, pressure, visibility or accessibility limits",()=>{
    const music=readWall(null,"studio-music-1");
    expect(motionLimit(true,true,false,false,false)).toBe("");
    for(const [visible,motion,low,reduced,saving] of [
      [false,true,false,false,false],[true,false,false,false,false],[true,true,true,false,false],
      [true,true,false,true,false],[true,true,false,false,true],
    ] as const){
      const limit=motionLimit(visible,motion,low,reduced,saving);
      expect(limit).not.toBe("");
      expect(wallState("p",music,"night",!limit)).toMatchObject({animated:true,playing:false});
    }
    expect(wallState("p",{...music,paused:true},"night",true).playing).toBe(false);
  });
});
