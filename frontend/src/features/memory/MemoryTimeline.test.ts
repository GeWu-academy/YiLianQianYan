import {describe,it,expect} from "vitest";
import {timelineDays,relatedMemories,promotionLabel} from "./MemoryTimeline";
import type {MemoryRecord} from "../../api/memory";
import type {MemoryGraphSnapshot} from "./memoryGraphApi";

function record(id:string,updated_at:number):MemoryRecord{
  return {id,updated_at,created_at:1,content:id,category:"preference",source:"auto",metadata:JSON.stringify({promotion:"repeated_preference"})};
}
describe("memory timeline",()=>{
  it("groups by local day, newest first, without reordering the store",()=>{
    const items=[record("a",new Date(2026,0,1,18).getTime()),record("b",new Date(2026,0,2,1).getTime()),record("c",new Date(2026,0,2,10).getTime())];
    expect(timelineDays(items).map(([,list])=>list.map(item=>item.id))).toEqual([["c","b"],["a"]]);
    expect(items[0].id).toBe("a");
    expect(promotionLabel(items[1])).toContain("重复偏好");
    expect(promotionLabel({...items[1],metadata:JSON.stringify({promotion:"repeated_fact"})})).toContain("重复事实");
    expect(promotionLabel({...items[1],source:"manual",metadata:JSON.stringify({promotion:"reviewed_recent"})})).toContain("近期提炼");
    expect(promotionLabel({...items[1],metadata:"bad"})).toBe("");
  });
  it("only links confirmed neighbours visible in the returned graph",()=>{
    const snapshot={memories:[record("a",1),record("b",2)],relations:[
      {id:"1",source_memory_id:"a",target_memory_id:"b",label:"关联",status:"confirmed"},
      {id:"2",source_memory_id:"b",target_memory_id:"a",label:"候选",status:"pending"},
      {id:"3",source_memory_id:"z",target_memory_id:"b",label:"不可见",status:"confirmed"},
    ]} as MemoryGraphSnapshot;
    expect(relatedMemories(snapshot,"b").map(item=>item.memory.id)).toEqual(["a"]);
  });
});
