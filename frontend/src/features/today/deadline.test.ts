import {deadlineStatus} from "./DeadlineBadge";
import {describe,expect,it} from "vitest";
import {countdown,dateLabel,deadlines,linkedItem,moveDay,readDate,sameOrigin} from "./deadline";
import type {Element} from "hast";
import type {Day,Item} from "./day";

const today="2026-12-18";
describe("answer deadline tables",()=>{
  it("changes reminder colours at local day boundaries without generating a time slot",()=>{
    expect([-2,-1,0,1,2,3,4,7,8,31].map(offset=>deadlineStatus(moveDay(today,offset),today).tone))
      .toEqual(["overdue","overdue","today","tomorrow","near","near","week","week","later","later"]);
    expect(deadlineStatus("2027-01-01","2026-12-31")).toEqual({days:1,tone:"tomorrow"});
  });
  it("anchors incomplete dates to the original answer and recomputes day of week and remaining time",()=>{
    expect(readDate("12 月 27 日（周日）前",today)).toEqual({date:"2026-12-27",conflict:false,before:true});
    const jan=readDate("1 月 3 日 (周六) 前",today);
    expect(jan).toEqual({date:"2027-01-03",conflict:true,before:true});
    expect(dateLabel(jan.date,today)).toBe("2027年1月3日 周日");
    expect(countdown(jan.date,today)).toBe("还剩 16 天");
    expect(countdown(jan.date,"2027-01-04")).toBe("已过 1 天");
    expect(readDate("下周四（12 月 24 日）前",today).date).toBe("2026-12-24");
    expect(readDate("下周四",today).date).toBe("2026-12-24");
    expect(readDate("明天","2026-12-31").date).toBe("2027-01-01");
    expect(readDate("2027-02-29",today).date).toBe("");
    expect(readDate("12月25日至12月26日",today).date).toBe("");
    expect(readDate("2026/12/10",today).date).toBe("2026-12-10");
    expect(readDate("2026.12.25 16:00 前",today).before).toBe(false);
    expect(moveDay("2028-03-01",-1)).toBe("2028-02-29");
    expect(countdown("",today)).toBe("待确认");
  });

  it("matches stable row positions, preserving metadata and ignoring unrelated tables",()=>{
    const el=(tagName:string,children:Element[]):Element=>({type:"element",tagName,children,properties:{}});
    const cell=(text:string)=>({...el("td",[]),children:[{type:"text" as const,value:text}]});
    const table=(headers:string[])=>el("table",[
      el("thead",[el("tr",headers.map(cell))]),
      el("tbody",[el("tr",[el("td",[el("strong",[cell("课程作业")])]),cell("12月27日"),cell("小组")])]),
    ]);
    const base=new Date(today+"T12:00:00").getTime();
    expect(deadlines(table(["事项","截止","负责人"]),base)[0]).toMatchObject({title:"课程作业",date:"2026-12-27",row:0,detail:"负责人 小组"});
    expect(deadlines(table(["名称","发布日期","金额"]),base)).toEqual([]);
  });
  it("links edits by message and row, with duplicate checks scoped to the same conversation",()=>{
    const chat={conversation_id:"one",message_id:"answer",row:12};
    const task={chat,id:"one",title:"更新说明",deadline:"2026-12-22"} as Item;
    const day={plan:{items:[],upcoming:[task]}} as unknown as Day;
    expect(sameOrigin(chat,{...chat,row:13})).toBe(false);
    expect(linkedItem(day,chat,"旧名称","2026-12-20")).toBe(task);
    expect(linkedItem(day,{...chat,message_id:"other"},task.title,task.deadline!)).toBe(task);
    expect(linkedItem(day,{...chat,conversation_id:"other"},task.title,task.deadline!)).toBeUndefined();
  });
});
