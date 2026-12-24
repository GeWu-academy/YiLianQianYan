// Synthetic search receipts, real sandboxed HTML and media elements. No account,
// real chat or server profile. Public requests require --public-preview.
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createServer as http} from "node:http";
import {once} from "node:events";
import {existsSync} from "node:fs";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {chromium} from "playwright-core";

const root=resolve(import.meta.dirname,"..");
const output=resolve(process.argv[2]??"../target/reply-qa/sources");
await mkdir(output,{recursive:true});
const movie=await readFile(join(import.meta.dirname,"fixtures/interactive-reply.webm"));
const visits=[];
const site=http((req,res)=>{
  visits.push(req.url);
  if(req.url==="/video.webm?v=1")return res.writeHead(200,{"Content-Type":"video/webm","Content-Length":movie.length}).end(movie);
  if(req.url==="/failed.mp4")return res.writeHead(403).end();
  if(req.url==="/blocked")return res.writeHead(200,{"X-Frame-Options":"DENY","Content-Type":"text/html"}).end("<p>Restricted</p>");
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end('<button onclick="this.textContent=\'已响应\'">按一下</button>');
});
site.listen(0,"127.0.0.1");await once(site,"listening");
const url="http://127.0.0.1:"+site.address().port;
const fixture=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {DEFAULT_THEME} from "/src/theme/presets";
import {applyThemeToDom} from "/src/theme/applyTheme";
import MessageBubble from "/src/components/chat/MessageBubble";
import {projectConversationMessages} from "/src/features/execution/conversationProcess";
import UnifiedOutputs from "/src/features/outputs/UnifiedOutputs";
import ConversationOutputsModal from "/src/features/outputs/ConversationOutputsModal";
import "/src/index.css";
import {initializeControlSession} from "/src/api/controlSession";
await initializeControlSession();
applyThemeToDom(DEFAULT_THEME,"light");
const origin=${JSON.stringify(url)};
const sources=[["来源原文","/web?q=test"],["视频直链","/video.webm?v=1"],["限制嵌入","/blocked"],["不可播放","/failed.mp4"]]
  .map(([title,path])=>({url:origin+path,title,excerpt:"摘录示例"}));
if(location.search==="?public"){
  sources[0]={...sources[0],url:"https://example.com/"};
  sources[1]={...sources[1],url:"https://developer.mozilla.org/shared-assets/videos/flower.mp4"};
}
const result=JSON.stringify({kind:"web_search_sources",sources:[...sources,sources[0]]});
const call={toolCallId:"search",name:"ai_search",args:{},status:"success",result};
const doc={toolCallId:"create",name:"create_document",args:{},status:"success",result:JSON.stringify({
  kind:"word_document",resource_id:"report",name:"测试文档.docx",size:1024})};
const fence=String.fromCharCode(96).repeat(3);
const message={id:"one",role:"assistant",content:"[引用]("+sources[0].url+")"+String.fromCharCode(10,10)+
  [fence+"html","<button>演示</button>",fence].join(String.fromCharCode(10)),created_at:1,process:{tools:[{...call,execution:call},{...doc,execution:doc}]}};
function Saved(){
  const [open,toggle]=React.useState(false);
  return <><button onClick={()=>toggle(true)}>查看会话交付物</button>{open&&<ConversationOutputsModal conversationId="chat" onClose={()=>toggle(false)}/>}</>
}
const turns=projectConversationMessages({id:"chat",messages:[
  {id:"a",role:"user",content:"核对十一减四"},
  {id:"b",role:"assistant",content:"",tool_calls:[{id:"team-test",function:{name:"subagent_interaction_research",arguments:"{}"}}]},
  {id:"c",role:"tool",content:"11 - 4 = 7",tool_call_id:"team-test"},
  {id:"d",role:"assistant",content:"<tool_response>本机算术核对结果为 11 - 4 = 7。请核验问题中的数量关系，保留准确数值。</tool_response>"}
]});
Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.copied=text;}}});
window.external=[];
window.addEventListener("yilian:open-browser",e=>window.external.push(e.detail.url));
createRoot(document.querySelector("#root")).render(<MemoryRouter><main style={{padding:12,maxWidth:820}}>
  <MessageBubble message={message}/><MessageBubble message={turns.at(-1)}/><UnifiedOutputs workspaceId="space"/><Saved/>
</main></MemoryRouter>);`;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__sources.tsx"></script></html>';
const vite=await createServer({root,envDir:false,define:{"import.meta.env.VITE_CONTROL_SESSION_TOKEN":JSON.stringify("only-local-fixture".padEnd(40,"-"))},cacheDir:join(output,"vite-cache"),server:{host:"127.0.0.1",port:19960,strictPort:false,hmr:false,watch:null},logLevel:"error",
  plugins:[{name:"source-test",resolveId(id){if(id==="/__sources.tsx")return id;},load(id){if(id==="/__sources.tsx")return fixture;},
    configureServer(server){server.middlewares.use(async(req,res,next)=>{
      if(req.url!=="/__demo"&&req.url!=="/__demo?public")return next();
      res.setHeader("Content-Type","text/html");res.end(await server.transformIndexHtml(req.url,html));
    });}
  }]});
let browser;
try{
  await vite.listen();
  const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath,headless:true,args:["--mute-audio"]});
  const p=await browser.newPage({viewport:{width:960,height:700}});
  p.on("pageerror",e=>console.log(e.message));p.setDefaultTimeout(12500);
  const report={id:"word",kind:"conversation",source:{id:"chat",conversation_id:"chat"},title:"测试文档.docx",source_href:"/tasks",created_at:1,download_url:"file"};
  const preview={kind:"docx",status:"ready",truncated:false,text:"正文",presentation:{
    blocks:[{kind:"heading",text:"验收报告"},{kind:"table",rows:[["结构化预览"]]}],slides:[],sheets:[],entries:[]}};
  await p.route("**/api/**",route=>{
    const u=new URL(route.request().url());
    if(!u.pathname.startsWith("/api/"))return route.continue();
    if(u.pathname.endsWith("/code-candidates"))return route.fulfill({json:{candidates:[]},headers:{"Access-Control-Allow-Origin":"*"}});
    if(u.pathname==="/api/conversations/chat/outputs")return route.fulfill({json:{outputs:[{...report,kind:"word_document",resource_id:"report",status:"ready",source_tool:"create_document"}]},headers:{"Access-Control-Allow-Origin":"*"}});
    const json=u.pathname==="/api/outputs"?{outputs:[report]}:u.pathname.endsWith("/word/preview")?{resource_preview:preview,output:report,text:preview.text}:preview;
    return route.fulfill({json,headers:{"Access-Control-Allow-Origin":"*"}});
  });
  const fixtureUrl="http://127.0.0.1:"+vite.httpServer.address().port+"/__demo";
  await p.goto(fixtureUrl);
  const button=(name)=>p.getByRole("button",{name,exact:true});
  const dialog=p.getByRole("dialog");
  const reply=p.locator('[data-message-id=d]');
  await reply.getByText("11 - 4 = 7。",{exact:true}).waitFor();
  await reply.getByRole("button",{name:"复制回答",exact:true}).click();
  assert.equal(await p.evaluate(()=>window.copied),"11 - 4 = 7。");
  await button("就地运行").click();
  const frame=p.locator('iframe[title="回答内交互网页"]');
  const framePage=await (await frame.elementHandle()).contentFrame();
  assert.equal(await frame.getAttribute("sandbox"),"allow-scripts");
  assert(await framePage.evaluate(()=>{try{return !parent.document;}catch{return true;}}));
  assert(await framePage.evaluate(async u=>{try{await fetch(u,{mode:"no-cors"});return false;}catch{return true;}},url+"/leak"));
  await button("停止并查看源码").click();
  await p.getByText("查看搜索来源 · 4").click();
  assert.equal(visits.length,0);
  await p.locator(".reply-sources-list button").first().click();
  await dialog.getByText("摘录示例").waitFor();
  const control=p.frameLocator('[role=dialog] iframe').getByText("按一下");
  await control.waitFor();
  await dialog.evaluate(panel=>Promise.allSettled(panel.getAnimations().map(animation=>animation.finished)));
  await control.focus();await control.press("Enter");
  await p.frameLocator('[role=dialog] iframe').getByText("已响应").waitFor();
  assert.deepEqual(visits,["/web?q=test"]);
  const close=async()=>{await dialog.locator("button[aria-label^=关闭]").click();await dialog.waitFor({state:"detached"});};
  await close();
  await p.locator(".reply-sources-list button").nth(1).click();
  await dialog.locator("video").evaluate(async v=>{v.muted=true;await v.play()});
  await p.waitForFunction(()=>document.querySelector("video")?.currentTime>0);await close();
  await p.locator(".reply-sources-list button").nth(2).click();
  await dialog.getByText(/若页面空白、需要登录或限制嵌入/).waitFor();
  await button("在内置浏览器打开").click();
  assert.deepEqual(await p.evaluate(()=>window.external),[url+"/blocked"]);
  await p.locator(".reply-sources-list button").nth(3).click();
  await dialog.getByRole("alert").waitFor();await close();
  for(const name of ["预览附件 测试文档.docx","查看成果","查看会话交付物"]){
    await button(name).click();
    await dialog.getByRole("cell",{name:"结构化预览"}).waitFor();
    await close();
  }
  if(process.argv.includes("--public-preview")){
    // Only an explicitly opted-in run navigates the preview frame to a public site.
    const external="https://example.com/";
    let requested=0,observed=0;
    p.on("request",r=>{if(r.url()===external)requested++;});
    p.on("requestfailed",r=>{if(r.url()===external)console.log("Public fixture failed:",r.failure()?.errorText);});
    p.on("response",r=>{if(r.url()===external)observed=r.status();});
    const media="https://developer.mozilla.org/shared-assets/videos/flower.mp4";
    const responses=[];
    p.on("response",r=>{if(r.url()===media)responses.push(r.status());});
    await p.goto(fixtureUrl+"?public");
    await p.getByText("查看搜索来源 · 4").click();
    const link=p.locator(".reply-sources-list button").first();
    assert.equal(requested,0);
    await link.click();
    const panel=p.locator('[role=dialog] iframe');
    assert.equal(await panel.getAttribute("src"),external);
    try{
      await p.frameLocator('[role=dialog] iframe').locator("p").filter({hasText:"This domain is for use"}).waitFor({timeout:24000});
    }catch(e){
      console.log("Public preview",requested,observed,await panel.getAttribute("src"),p.frames().map(f=>f.url().slice(0,48)));
      throw e;
    }
    assert.equal(observed,200);
    assert.equal(p.url(),fixtureUrl+"?public");
    await close();
    await writeFile(join(output,"public-source.json"),JSON.stringify({site:external,status:observed,requests:requested,bodyTextVisible:true,unchangedRoute:true}));
    assert.equal(responses.length,0);
    await p.locator(".reply-sources-list button").nth(1).click();
    const video=dialog.locator("video");
    await video.evaluate(async v=>{v.muted=true;await v.play()});
    await p.waitForFunction(()=>document.querySelector("video")?.currentTime>0.45);
    const first=await video.evaluate(v=>{v.pause();return v.currentTime});
    await p.waitForTimeout(230);
    assert.equal(await video.evaluate(v=>v.currentTime),first);
    await video.evaluate(v=>v.play());
    await p.waitForFunction(t=>document.querySelector("video").currentTime>t+.35,first);
    const second=await video.evaluate(v=>({time:v.currentTime,width:v.videoWidth,height:v.videoHeight}));
    assert(second.width>0&&second.height>0&&responses.some(x=>x===200||x===206));
    assert.equal(p.url(),fixtureUrl+"?public");
    await close();
    await writeFile(join(output,"public-video.json"),JSON.stringify({media,responses,pausedAt:first,resumed:second,unchangedRoute:true}));
  }
  await p.setViewportSize({width:390,height:844});
  assert(await p.locator(".reply-sources-list").evaluate(e=>e.scrollWidth<=e.clientWidth+2));
  await writeFile(join(output,"source-results.json"),JSON.stringify({fixture:"synthetic receipts and document projection, real HTTP/iframe/video",visits,checks:["team handback rendered and copied without internal instructions","sandbox and no parent document access","no request before click","interactive search result","media playback clock","restricted frame offers native fallback","403 media error shown","Word in chat, unified and conversation outputs","390px source list"],status:"PASS"}));
  console.log("PASS sandbox, source list + summary, direct video, denied frame fallback, failed stream, create_document and unified output cards");
}finally{await browser?.close();await vite.close();site.closeAllConnections();site.close()}
