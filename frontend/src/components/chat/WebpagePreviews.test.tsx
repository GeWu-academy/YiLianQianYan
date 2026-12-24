import {describe,it,expect} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import ConversationMarkdown from "./ConversationMarkdown";
import WebpagePreviews,{previewTarget} from "./WebpagePreviews";
import type {ProcessToolCall} from "../../types";

const call:ProcessToolCall={name:"open_url",toolCallId:"target",args:{url:"https://www.bilibili.com/"}};
const image={id:"image",resourceId:"r-1",title:"哔哩哔哩",webCallId:"target"};
describe("chat website previews",()=>{
  it("links the approved URL from the exact call and never embeds a network page in chat",()=>{
    const result=renderToStaticMarkup(<WebpagePreviews calls={[call,call]} images={[image]}/>);
    expect(result.match(/进入网页 www.bilibili.com/g)).toHaveLength(1);
    expect(result).toContain("哔哩哔哩");
    expect(result).not.toContain("iframe");
    expect(result).not.toContain("https://");
    expect(renderToStaticMarkup(<WebpagePreviews calls={[call]} images={[{...image,webCallId:"other"}]}/>)).toBe("");
  });
  it("routes a matching text link directly without a second preview dialog",()=>{
    const markup=renderToStaticMarkup(<ConversationMarkdown text="[示例](https://example.org/)" directLinks={new Set(["https://example.org/"])}/>);
    expect(markup).toContain('href="https://example.org/"');
    expect(markup).not.toContain('title="预览网页"');
  });
  it("restores persisted URLs, including the query, without displaying it on the card",()=>{
    const url="https://example.org/path?q=中文#latest";
    const stored={...call,arguments:JSON.stringify({url})};
    expect(previewTarget(stored)?.href).toBe(new URL(url).href);
    expect(renderToStaticMarkup(<WebpagePreviews calls={[stored]} images={[image]}/>)).not.toContain("latest");
  });
  it("keeps the play card and skips new links for controls on the same page",()=>{
    const video={...call,args:{url:"https://example.org/video/1",mode:"play"},result:"视频播放卡已准备好"};
    expect(renderToStaticMarkup(<WebpagePreviews calls={[video]} images={[image]}/>)).toContain("进入网页 example.org");
    for(const mode of ["pause","resume"]){
      const control={...video,arguments:JSON.stringify({...video.args,mode})};
      expect(previewTarget(control)).toBeUndefined();
      expect(renderToStaticMarkup(<WebpagePreviews calls={[control]} images={[image]}/>)).toBe("");
    }
  });
  it("leaves external, rejected and unrelated calls alone and gives failed renders an entry",()=>{
    for(const args of [{url:"file:///tmp/a"},{url:"https://user:secret@example.org/"},{url:"https://example.org/",mode:"external"}]){
      expect(previewTarget({...call,args})).toBeUndefined();
    }
    expect(renderToStaticMarkup(<WebpagePreviews calls={[{...call,result:"用户拒绝"}]}/>)).toBe("");
    expect(renderToStaticMarkup(<WebpagePreviews calls={[{...call,result:"网页预览暂不可用"}]}/>)).toContain("进入网页");
  });
});
