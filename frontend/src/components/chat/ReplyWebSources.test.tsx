import {describe,expect,it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {replyWebSources,ReplySourcesList} from "./ReplyWebSources";
import {onlineKind,isHtmlSnippet} from "../../features/resources/InteractivePreview";

const results=JSON.stringify({kind:"web_search_sources",sources:[
  {url:"https://example.org/demo?x=1#part",title:"页面",excerpt:"第一条摘要"},
  {url:"not an address",title:"无效文本"},
  {url:"https://user:pass@example.org/secret",title:"内含凭据"},
  {url:"javascript:alert(1)",title:"无效协议"},
  {url:"https://example.org/demo?x=1#part",title:"重复链接"},
  {url:"https://example.org/clip.WEBM?t=1",title:"视频"}
]});
const tool={name:"ai_search",toolCallId:"search",result:results};
describe("search source previews",()=>{
  it("retains valid sources after a malformed item, drops duplicates and preserves the URL",()=>{
    const sources=replyWebSources([tool,tool]);
    expect(Array.from(sources.keys())).toEqual(["https://example.org/demo?x=1#part","https://example.org/clip.WEBM?t=1"]);
    const html=renderToStaticMarkup(<ReplySourcesList sources={sources}/>);
    expect(html).toContain("查看搜索来源 · 2");
    expect(html).not.toMatch(/iframe|<video|内含凭据|重复链接/);
  });
  it("uses the complete result and ignores failed or unrelated calls",()=>{
    const execution={...tool,status:"success" as const,args:{}};
    expect(replyWebSources([{...tool,result:'{"kind":',execution}]).size).toBe(2);
    expect(replyWebSources([{...tool,execution:{...execution,status:"error"}},{...tool,name:"read_file"}]).size).toBe(0);
  });
  it("distinguishes direct media from site pages and recognizes runnable HTML",()=>{
    expect(onlineKind("https://example.org/v.MP4?a=2")).toBe("预览视频");
    expect(onlineKind("https://example.org/v?i=a.mp4")).toBe("预览网页");
    expect(onlineKind("https://example.org/v.MP3#4")).toBe("预览音频");
    expect(isHtmlSnippet("","<!doctype html><html></html>")).toBe(true);
    expect(isHtmlSnippet("html5","<button>click</button>")).toBe(true);
    expect(isHtmlSnippet("txt","<html>")).toBe(false);
  });
});
