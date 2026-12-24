import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ToolCallCard from "./ToolCallCard";
import MessageProcess from "./MessageProcess";
import type { ToolCallRecord } from "../../types";

const failure:ToolCallRecord={toolCallId:"vision-missing-key",name:"vision_analysis",args:{prompt:"描述这张已提供的图片"},status:"error",result:"No API key configured",verificationStatus:"failed",verificationReason:"工具执行失败"};
const render=(element:React.ReactNode)=>renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);

describe("visible tool failures",()=>{
  it("keeps browser recovery guidance free of internal model instructions",()=>{
    const result="网页预览暂不可用，未切换页面。请提示用户点击链接进入，不要改用其他工具打开或重复尝试。";
    const html=render(<ToolCallCard {...failure} name="open_url" result={result} compact/>);
    expect(html).toContain("点「进入网页」");
    expect(html).not.toContain("请提示用户");
    const review=render(<ToolCallCard {...failure} name="visible_browser_click" result="unknown_requires_review: An earlier action on this tab" compact/>);
    expect(review).toContain("核对后再继续");
    expect(review).not.toContain("An earlier action");
  });
  it("shows the original search error until a verified alternate source is cited",()=>{
    const url="https://example.org/article";
    const process={tools:[
      {name:"ai_search",toolCallId:"s",execution:{...failure,toolCallId:"s",name:"ai_search",result:"搜索服务的可用额度已用完。"}},
      {name:"web_fetch",toolCallId:"w",execution:{...failure,toolCallId:"w",name:"web_fetch",status:"success" as const,verificationStatus:"passed" as const,args:{url}}}
    ]};
    expect(render(<MessageProcess process={process}/>)).toContain("1 项失败");
    const recovered=render(<MessageProcess process={process} answer={"[依据]("+url+")"}/>);
    expect(recovered).toContain("已改用公开资料");
    expect(recovered).toContain("搜索服务的可用额度已用完");
    expect(recovered).not.toMatch(/<details[^>]*open=""/);
  });
  it("counts an approval refusal separately from a failed execution",()=>{
    const execution:ToolCallRecord={toolCallId:"declined",name:"set_skill_trigger",args:{},status:"error",approvalStatus:"rejected"};
    const html=render(<MessageProcess process={{tools:[{toolCallId:execution.toolCallId,name:execution.name,execution}]}}/>);
    expect(html).toContain("1 项已拒绝");
    expect(html).toContain("本次操作没有执行");
    expect(html).not.toContain("项失败");
    expect(html).not.toContain("执行失败");
  });
  it("shows the real cause before technical details are opened",()=>{
    const html=render(<ToolCallCard {...failure} compact/>);
    expect(html).toContain("图像理解服务所选厂商账户尚未配置 API 密钥");
    expect(html).toContain('href="/settings?section=vision"');
    expect(html).toContain("执行失败");
    expect(html).not.toContain("验证失败：工具执行失败");
    expect(html).toContain('aria-expanded="false"');
  });
  it("opens a failed process and gives it an explicit failure count",()=>{
    const html=render(<MessageProcess process={{tools:[{toolCallId:failure.toolCallId,name:failure.name,args:failure.args,execution:failure}]}}/>);
    expect(html).toMatch(/<details[^>]*open=""/);
    expect(html).toContain("1 项失败");
  });
  it("keeps verification failure distinct when execution itself succeeded",()=>{
    const html=render(<ToolCallCard {...failure} status="success" result="工具返回成功" verificationReason="窗口状态未改变"/>);
    expect(html).toContain("验证失败：窗口状态未改变");
    expect(html).not.toContain("检查图像理解配置");
  });
});
