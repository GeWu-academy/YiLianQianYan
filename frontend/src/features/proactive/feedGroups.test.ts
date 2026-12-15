import {it,expect} from "vitest";
import {groupActivity,references} from "./feedGroups";
const alert={id:"old",at:10,title:"微信 · 微信当前会话有新消息",summary:"有新的依据，已合并到原目标",kind:"updated",goal_id:"wx1"};
it("collapses repeated updates, keeps newest time and every original reference",()=>{
 const newer={...alert,id:"new",at:30};
 const [row]=groupActivity([alert,newer,{...alert,id:"mid",at:20},newer]);
 expect(row.at).toBe(30);expect(row.times).toEqual([30,20,10]);
 expect(row.id).toBe(groupActivity([alert])[0].id);
 expect(references(row)).toEqual([row.id,"new","mid","old"]);
});
it("keeps different goals, changed progress and real actions apart",()=>{
 expect(groupActivity([alert,{...alert,id:"b",goal_id:"wx2"},{...alert,id:"c",summary:"已整理"},{...alert,id:"d",kind:"done"},{...alert,id:"e",kind:"done"}])).toHaveLength(5);
});

it("folds the first software notification with later evidence while keeping other states",()=>{
 const created={...alert,id:"first",at:1,kind:"created",summary:"软件通知"};
 const result=groupActivity([created,alert,{...alert,id:"done",kind:"done"}],new Set(["wx1"]));
 expect(result).toHaveLength(2);expect(result[0].ids).toEqual(["old","first"]);
});
