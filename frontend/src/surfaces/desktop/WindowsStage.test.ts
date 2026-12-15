import {it,expect} from "vitest";
import {stageGroups} from "./WindowsStage";

it("keeps front-to-back grouping and only joins windows explicitly selected together",()=>{
  const tasks=["Editor","Web","editor","Files"].map((app,i)=>({app,id:String(i),title:"tab "+i,minimized:false}));
  expect(stageGroups(tasks,[]).map(([,rows])=>rows.map(t=>t.id))).toEqual([["0","2"],["1"],["3"]]);
  expect(stageGroups(tasks,["0","3"]).map(([id,rows])=>[id,rows.map(t=>t.id)])).toEqual([
    ["group",["0","3"]],["app:web",["1"]],["app:editor",["2"]]
  ]);
});

it("keeps a minimized window accessible next to its active sibling",()=>{
  const tasks=[false,true].map((minimized,i)=>({app:"Editor",id:String(i),title:"tab "+i,minimized}));
  expect(stageGroups(tasks,[])).toHaveLength(2);
  expect(stageGroups(tasks,["0","1"])).toHaveLength(1);
});
