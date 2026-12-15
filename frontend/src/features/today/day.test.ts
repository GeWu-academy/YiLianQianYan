import {expect,it} from "vitest";
import {category,clock,dayGreeting,differences,estimate,minutes,type Day} from "./day";

it("uses local periods, including noon after a late sign-in",()=>{
 expect([5,6,10,11,13,14,17,18,23].map(dayGreeting)).toEqual(["夜深了","早上好","早上好","中午好","中午好","下午好","下午好","晚上好","晚上好"]);
});
it("uses task history only after two samples, with outliers bounded by a median",()=>{
 expect(category("测试新功能")).toBe("开发");
 expect(estimate({"写作":[40]},"写报告")).toBeNull();
 expect(estimate({"写作":[40,621,43]},"项目报告")).toBe(45);
});
it("shows the time adjustment once per task even when split",()=>{
 const plan=(a:number)=>({plan:{items:[{id:"task",title:"设计稿"}]},agenda:[{id:"task",start:a},{id:"task",start:a+150}]} as Day);
 expect(differences(plan(540),plan(630))).toEqual(["设计稿  09:00 → 10:30"]);
 expect(differences(plan(540),plan(540))).toEqual([]);
});
it("round trips times without turning midnight into a missing deadline",()=>{
 for(const n of [0,30,60,1230,1439])expect(minutes(clock(n))).toBe(n);
 expect(minutes("")).toBeNull();
});