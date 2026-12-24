import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ProcessToolCall,ToolCallRecord } from "../../types";
import MemoryReceipt from "./MemoryReceipt";

const id = "10a32365-d7ba-4361-a27b-205d97e56954";
function call(result:string,overrides:Partial<ToolCallRecord>={}):ProcessToolCall {
  const record:ToolCallRecord={ toolCallId:"save-1",name:"save_memory",args:{},status:"success",
    verificationStatus:"passed",result, ...overrides };
  return {toolCallId:record.toolCallId,name:record.name,result:record.result,execution:record};
}
const markup=(...calls:ProcessToolCall[])=>renderToStaticMarkup(<MemoryRouter><MemoryReceipt calls={calls}/></MemoryRouter>);
const saved="已保存为当前档案记忆（ID："+id+"）";

describe("verified chat memory shortcuts",()=>{
  it("shows record scope, links the actual memory and collapses duplicate receipts",()=>{
    const html=markup(call(saved),call("当前档案已有相同记忆，未重复保存（ID："+id+"）",{toolCallId:"duplicate"}));
    expect(html).toContain('href="/memory?record='+id+'"');
    expect(html.split("查看记忆")).toHaveLength(2);
    expect(html).toContain("当前档案");
    expect(html).not.toContain("ID：");
    expect(markup(call("已保存为本对话记忆（ID："+id+"）"))).toContain("本对话");
    expect(markup(call("已保存为本工作空间记忆（ID："+id+"）"))).toContain("本工作空间");
  });
  it("distinguishes correction and withdrawal, and the latest action wins",()=>{
    const corrected=call("已纠正原记忆（ID："+id+"）",{name:"update_memory"});
    const withdrawn=call("已撤回原记忆（ID："+id+"）",{name:"update_memory",toolCallId:"withdraw"});
    expect(markup(corrected)).toContain("查看纠正记录");
    const html=markup(corrected,withdrawn);
    expect(html).toContain("查看撤回记录");
    expect(html).not.toContain("查看纠正记录");
  });
  it("requires a successful verified memory tool and an exact paired receipt",()=>{
    const raw=call(saved);
    for(const input of [
      {...raw,execution:undefined}, {...raw,toolCallId:"other"},
      call(saved,{status:"error"}), call(saved,{verificationStatus:"failed"}),
      call(saved,{verificationStatus:"not_requested"}),call(saved,{approvalStatus:"rejected"}),
      call(saved,{name:"read_file"}), call(saved,{name:"update_memory"}),call(saved+" 后续文字"),
      call("已保存为当前档案记忆（ID：../other）"),
    ])expect(markup(input)).toBe("");
  });
});
