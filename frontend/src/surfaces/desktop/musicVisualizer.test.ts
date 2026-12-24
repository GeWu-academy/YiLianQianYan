import {describe,it,expect} from "vitest";
import {displayTime,musicOwner,nextTrack,prepareTracks} from "./musicLibrary";
import {bandPeak,sampleEnergy,spectrumEdges} from "./musicSpectrum";

describe("desktop audio playlist",()=>{
  it("keeps profiles and pages separate",()=>{
    expect(musicOwner("ab","c")).not.toEqual(musicOwner("a","bc"));
    expect(musicOwner("project A","music")).not.toEqual(musicOwner("project B","music"));
  });
  it("recognizes legitimate audio, drops empty/other files and deduplicates newly added tracks",()=>{
    const audio=new File(["sample"],"first.wav",{type:"audio/wav",lastModified:1});
    const audio2=new File(["sample2"],"second.flac",{lastModified:2});
    const result=prepareTracks("example",[],[audio,audio2,new File([],"empty.wav"),new File(["doc"],"readme.txt"),audio]);
    expect(result.added.map(t=>t.name)).toEqual(["first.wav","second.flac"]);
    expect(result.duplicate).toBe(1);
    expect(result.invalid).toBe(2);
    expect(prepareTracks("example",result.added,[audio]).added).toHaveLength(0);
    expect(prepareTracks("example",result.added,[]).added).toHaveLength(0);
  });
  it("never implicitly wraps the queue in sequence mode",()=>{
    expect(nextTrack(1,3,"sequence")).toBe(2);
    expect(nextTrack(2,3,"sequence")).toBeNull();
    expect(nextTrack(2,3,"all")).toBe(0);
    expect(nextTrack(1,3,"one")).toBe(1);
    expect(nextTrack(-1,0,"all")).toBeNull();
  });
  it("formats elapsed time, including hour-long recordings",()=>{
    expect(displayTime(61.999)).toBe("01:01");
    expect(displayTime(3601)).toBe("1:00:01");
    expect(displayTime(Infinity)).toBe("00:00");
  });
});
describe("desktop spectrum",()=>{
  it("derives energy only from input samples and clamps to a unit interval",()=>{
    expect(sampleEnergy(new Float32Array(2048))).toBe(0);
    expect(sampleEnergy(new Float32Array([.125,-.125]))).toBeGreaterThan(0);
    expect(sampleEnergy(new Float32Array([.125,-.125]))).toBeLessThan(sampleEnergy(new Float32Array([.25,-.25])));
    expect(sampleEnergy(new Float32Array([1,-1]))).toBe(1);
  });
  it("keeps log bands ordered and in the real FFT bounds",()=>{
    for(const rate of [8000,22050,44100,48000,96000]){
      const edges=spectrumEdges(64,2048,rate);
      expect(edges).toHaveLength(65);
      expect(edges[0]).toBeGreaterThanOrEqual(1);
      expect(edges[64]).toBeLessThanOrEqual(1024);
      expect(edges).toEqual([...edges].sort((a,b)=>a-b));
    }
    expect(bandPeak(new Uint8Array([0,255,8,0]),1,3)).toBe(1);
    expect(bandPeak(new Uint8Array([0,255,8,0]),1,1)).toBe(1);
  });
});
