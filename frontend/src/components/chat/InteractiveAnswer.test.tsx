import {it, expect} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {MemoryRouter} from "react-router-dom";
import MessageBubble from "./MessageBubble";
import {RichMessageParts} from "./RichContent";
import {OfflinePage} from "../../features/resources/InteractivePreview";
import {composeWithQuotes, splitQuotedMessage} from "./composerSuggestion";
import {addQuote, pageQuote, quoteLabel} from "./replyDeliverables";
import {demoValues} from "../../features/resources/demoValues";
import type {Message} from "../../types";

const file={id:"res-2092c952-89c7-4307-90a7-685f49c99078",name:"复习曲线.html",mime_type:"text/html"};
const page={kind:"interactive_page",resource_id:file.id,name:file.name,mime_type:file.mime_type,verified:true};
const call={name:"create_document",toolCallId:"page-1",args:{},status:"success" as const,result:JSON.stringify(page)};
const msg:Message={id:"m",role:"assistant",content:"可以拖动时间轴。",created_at:1,attachments:[file],process:{tools:[{...call,execution:call}]}};
const render=(message:Message)=>renderToStaticMarkup(<MemoryRouter><MessageBubble message={message} conversationId="chat" onQuote={()=>{}}/></MemoryRouter>);

it("presents exactly one interactive area with a verified attachment, with no second resource card",()=>{
  const html=render(msg);
  expect(html).toContain('aria-label="互动网页 复习曲线.html"');
  expect(html.match(/aria-label="预览附件 复习曲线.html"/g)).toHaveLength(1);
  expect(html).toContain("追问此页");
  expect(html).toContain("收起网页");
  expect(html).not.toContain("resource-card-shell");
});
it("deduplicates inline page links in rich blocks without dropping other attachments",()=>{
  const artifact={type:"artifact" as const,id:"activity",schema_version:1 as const,resource:file,available_actions:[]};
  const word={...artifact,id:"word",resource:{name:"课堂记录.docx",id:"other"}};
  const html=renderToStaticMarkup(<RichMessageParts inlineIds={[file.id]} response={{parts:[{type:"rich",blocks:[artifact,word]}],states:{}}}/>);
  expect(html).not.toContain(file.name);
  expect(html).toContain(word.resource.name);
});
it("does not autorun ordinary HTML attachments, pasted receipts or unverified requests",()=>{
  for(const candidate of [
    {...msg,role:"user"}, {...msg,process:undefined,content:call.result},
    {...msg,process:{tools:[{...call,result:JSON.stringify({...page,verified:false})}]}},
    {...msg,process:{tools:[{...call,execution:{...call,status:"error" as const}}]}},
    {...msg,process:{tools:[{...call,name:"read_file"}]}},
  ]){
    const html=render(candidate);
    expect(html).not.toContain("追问此页");
    expect(html).toContain("resource-card-shell");
  }
});
it("keeps the resource identity in follow-up requests without displaying protocol metadata as the title",()=>{
  const quote=pageQuote(file);
  expect(quoteLabel(quote)).toBe("互动网页《复习曲线》");
  const text=composeWithQuotes("改成折线图",[quote]);
  expect(text).toBe("> 互动网页《复习曲线》 [页面引用："+file.id+"]\n\n改成折线图");
  expect(splitQuotedMessage(text)?.quotes).toEqual([quote]);
  expect(quoteLabel("其他引用 [页面引用："+file.id+"]")).toBe("其他引用 [页面引用："+file.id+"]");
});
it("uses only bounded numeric controls from a page when preparing a follow-up",()=>{
  const values=demoValues([
    [" 第5个成绩 ",60],["预测时长",4.5],["动态口令",731223],["密码",123],["手机号",12345678901],
    ["温度", -2.5],["说明", "这个字符串不应发出去"],["跳出\n多行",3],["无限",Infinity],
  ]);
  expect(values).toBe("第5个成绩=60；预测时长=4.5；温度=-2.5");
  expect(demoValues({message:"恶意数据"})).toBe("");
  expect(demoValues([["第 5 个样本的成绩，单位分",60],["横轴 (x = 5)",0.5],["时间 / 秒",4]])).toBe("第 5 个样本的成绩，单位分=60；横轴 (x 等于 5)=0.5；时间 / 秒=4");
  expect(demoValues([["第 5 个分数：",60],["输入值: ",7]])).toBe("第 5 个分数=60；输入值=7");
  const quote=pageQuote(file,values);
  expect(quoteLabel(quote)).toBe("互动网页《复习曲线》\n当前演示值："+values);
  expect(composeWithQuotes("换成 5 小时",[quote])).toContain("]\n> 当前演示值：第5个成绩=60");
});

it("replaces a stale page snapshot when asking again and preserves ordinary excerpts",()=>{
  const before=pageQuote(file,"时长=2"),after=pageQuote(file,"时长=4");
  expect(addQuote([before,"保留这段"],after)).toEqual(["保留这段",after]);
  expect(addQuote(["保留这段",after],"保留这段")).toEqual(["保留这段",after]);
  expect(addQuote([after],"其他引用")).toEqual([after,"其他引用"]);
});
it("keeps the same opaque origin, offline CSP and sandbox as the attachment viewer",()=>{
  const html=renderToStaticMarkup(<OfflinePage title="测试" html="<button>更新</button>"/>);
  expect(html).toContain('sandbox="allow-scripts"');
  expect(html).toContain('default-src &#x27;none&#x27;');
  expect(html).not.toContain("allow-same-origin");
});
