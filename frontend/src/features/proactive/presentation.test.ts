import {describe,expect,it} from "vitest";
import type {Activity,Goal} from "../../api/proactive";
import {localRoute,selectGoals,timeline} from "./presentation";

function goal(id:string,status:Goal["status"],priority=1):Goal {
  return {id,kind:"manual",title:"跟进"+id,status,priority,workspace_id:null,muted:false,created_at:1,updated_at:3,
    action:"检查材料",review:null,evidence:"用户委托",next:"补充数据",route:null,conversation_id:null};
}

describe("proactive activity",()=>{
  it("puts waiting tasks first and keeps muted work visible",()=>{
    const items=[goal("a","tracking",9),goal("b","waiting"),{...goal("c","reviewed",5),muted:true},goal("d","done"),goal("e","stopped")];
    expect(selectGoals(items,"active","").map(g=>g.id)).toEqual(["b","a","c"]);
    expect(selectGoals(items,"closed","").map(g=>g.id)).toEqual(["d","e"]);
    expect(selectGoals(items,"waiting","").map(g=>g.id)).toEqual(["b"]);
    expect(items[0].id).toBe("a");
  });
  it("finds a decision or evidence without changing the goal",()=>{
    const items=[goal("one","tracking"),{...goal("two","reviewed"),review:"会议延期"}];
    expect(selectGoals(items,"active"," 会议延期 ")).toEqual([items[1]]);
    expect(selectGoals(items,"active","材料")).toHaveLength(2);
    expect(selectGoals(items,"active","不存在")).toHaveLength(0);
  });
  it("keeps diary entries in their local day and latest first",()=>{
    const event=(title:string,hour:number):Activity=>({id:title,goal_id:"x",title,kind:"update",summary:"复查",at:new Date(2026,11,15,hour).getTime()});
    const log=[event("昨晚",-1),event("今天一早",7),event("今天上午",10)];
    expect(timeline(log,"").map(([,items])=>items.map(e=>e.title))).toEqual([["今天上午","今天一早"],["昨晚"]]);
    expect(timeline(log,"昨天")).toHaveLength(0);
  });
  it("only follows application-local sources",()=>{
    expect(localRoute("/task-world/project?node=a#focus")).toBe("/task-world/project?node=a#focus");
    for(const path of ["//host","https://example.org","/api/settings","/floating/pet","/a/../api/tools","/\\host",null])expect(localRoute(path)).toBeNull();
  });
});
