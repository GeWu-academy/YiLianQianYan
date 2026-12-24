import {describe, expect, it} from "vitest";
import type {Message,ToolCallRecord} from "../../types";
import {modeHint} from "./chatRequestOptions";
import {describeProgress,recoveryFor} from "./turnGuide";
import {presentExecutionError} from "./errorDisplay";

const tool=(name:string,changes:Partial<ToolCallRecord>={}):ToolCallRecord=>({
  name,toolCallId:name,status:"success",args:{},...changes,
});
const turn=(id:string,records:ToolCallRecord[]):Message[]=>[
  {id,role:"user",content:"准备汇报",created_at:10},
  {id:id+"-answer",role:"assistant",content:"",created_at:12,process:{
    tools:records.map(execution=>({name:execution.name,toolCallId:execution.toolCallId,execution})),
  }},
];

describe("step feedback and recovery",()=>{
  it("distinguishes successful returns, verified changes and failed verification",()=>{
    const tools=[tool("read_file"),tool("write_file",{verificationStatus:"passed"}),
      tool("edit_file",{verificationStatus:"failed"}),tool("bash",{status:"error",approvalStatus:"rejected"}),
      tool("web_fetch",{status:"running"})];
    expect(describeProgress(tools)).toEqual({label:"正在读取网页或仓库文件",returned:2,verified:1,failed:1});
    expect(describeProgress([tool("edit_file",{verificationStatus:"pending"})]).label).toBe("正在核对编辑文件");
    expect(describeProgress([], {scope:"read"}).label).toBe("正在查阅上下文");
    const lookup={reasons:["public_lookup"]};
    expect(describeProgress([tool("ai_search",{status:"running"})],lookup).label).toBe("正在查询公开资料");
    expect(describeProgress([tool("web_fetch",{status:"running"})],lookup).label).toBe("正在核对来源原文");
  });
  it("keeps earlier turns and sensitive argument or result text out of the draft",()=>{
    const records=[...turn("earlier",[tool("bash",{verificationStatus:"passed"})]),
      ...turn("current",[tool("read_file",{args:{path:"private-name"},verificationStatus:"passed"}),
        tool("write_file",{result:"private contents"}),tool("edit_file",{status:"error"}),
        tool("software_wechat_send",{status:"error",approvalStatus:"rejected"})])];
    const hint=recoveryFor(records,"current")!;
    expect(hint.facts).toEqual(["已验证 1 项 · 读取文件","已返回、未验证 1 项","失败 1 项","已拒绝 1 项"]);
    expect(hint.failed).toBe("编辑文件");
    expect(hint.draft).toContain("读取文件");
    expect(hint.draft).not.toMatch(/写入文件|private|执行命令|发送微信消息/);
    expect(recoveryFor(records,"earlier")).toBeUndefined();
    expect(recoveryFor(records,"unknown")).toBeUndefined();
  });
  it("makes mode suggestions without switching automatically or treating questions as commands",()=>{
    expect(modeHint("请帮我创建文件","chat")).toContain("自动模式");
    expect(modeHint("请安装技能","chat")).toContain("调用技能");
    expect(modeHint("请运行脚本","auto")).toBeUndefined();
    expect(modeHint("如何安装技能","chat")).toBeUndefined();
    expect(modeHint("不用创建文件","chat")).toBeUndefined();
    expect(presentExecutionError("denied by explicit access rule").action?.href).toBe("/settings?section=permissions");
    expect(presentExecutionError("No API key configured").action?.href).toBe("/settings?section=model");
    expect(presentExecutionError("tool not found in registry").action?.href).toContain("harness");
  });
});
