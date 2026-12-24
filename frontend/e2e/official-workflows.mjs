// Full React pages and ChatView, with a disposable profile and synthetic API.
// No real requests are sent to YiLian, external sites, tools, or model endpoints.
import assert from "node:assert/strict";
import {createServer as temporaryPort} from "node:net";
import {mkdir,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join,resolve} from "node:path";
import {chromium} from "playwright-core";
import {createServer} from "vite";

const root=resolve(import.meta.dirname,"..");
const output=resolve(process.argv[2]??"../target/official-workflows");
await mkdir(output,{recursive:true});
process.chdir(root);
const body=`
import React,{useLayoutEffect} from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter,Routes,Route,useLocation} from "react-router-dom";
import AgentsPage from "/src/pages/AgentsPage";
import WorkflowsPage from "/src/pages/WorkflowsPage";
import ChatView from "/src/components/chat/ChatView";
import {chatRuntime} from "/src/features/execution/chatRuntime";
import {emptyProfile} from "/src/features/agents/persona";
import {DEFAULT_THEME} from "/src/theme/presets";
import {applyThemeToDom} from "/src/theme/applyTheme";
import "/src/index.css";
import {initializeControlSession} from "/src/api/controlSession";
await initializeControlSession();
applyThemeToDom(DEFAULT_THEME,"light");
window.requests=[];
window.locations=[];
window.sends=[];
window.failWorkflows=false;
window.missingWorkflow=null;
const members=["interaction-general","interaction-research","interaction-creative","interaction-development"];
const agents=members.map((id,i)=>({id,name:["通用协调","研究分析","内容创作","软件开发"][i],description:"内部测试角色",allowed_tools:["ask_user","web_fetch"],capabilities:[],enabled:true,source:"builtin",persona_enabled:false}));
const team={id:"official-yilian",name:"忆涟协作组",coordinator_agent_id:members[0],member_agent_ids:members.slice(1),enabled:true};
const flows=["react-default","research","doc-generate","code-review","multi-agent"].map((id,i)=>({id,name:["自动分配","查证资料","文档交付","代码审查","团队协作"][i],nodes:[],tags:[],description:"隔离验证流程",is_builtin:true,created_at:1,updated_at:1}));
const conversation={id:"synthetic",title:"隔离对话",messages:[],created_at:1,updated_at:1};
window.fetch=async(url,options={})=>{
 const path=new URL(String(url),location.href).pathname;
 window.requests.push([options.method||"GET",path]);
 const answer=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
 if(path==="/api/chat/readiness")return answer({configured:true,available:true,provider:"synthetic",model:"offline"});
 if(path==="/api/chat/cli-providers"||path==="/api/provider-accounts")return answer([]);
 if(path==="/api/llm/models")return answer([]);
 if(path==="/api/security/approval-mode")return answer({mode:"on-request"});
 if(path==="/api/agents")return answer({agents});
 if(path==="/api/agent-teams")return answer({teams:[team]});
 if(path==="/api/workflows")return window.failWorkflows?answer({error:"test offline"},503):answer({workflows:flows.filter(f=>f.id!==window.missingWorkflow),active_id:null});
 if(path==="/api/workflow-graphs")return answer({graphs:[]});
 if(path==="/api/workflow-runs")return answer({runs:[]});
 if(path==="/api/tools")return answer(["ask_user","ai_search","web_fetch","write_todos","read_file","write_file","open_application"].map(name=>({name,description:name,risk_level:"low"})));
 if(path.startsWith("/api/agents/")&&path.endsWith("/profile"))return answer({...emptyProfile(),official_prompt:"复核证据与来源"});
 if(path.endsWith("/generation-options"))return answer({model:"demo",temperature:true,top_p:true});
 if(path==="/api/conversations")return answer(options.method==="POST"?conversation:[]);
 if(path==="/api/conversations/synthetic")return answer(conversation);
 if(path==="/api/workspaces")return answer({workspaces:[]});
 return answer({error:"synthetic endpoint unavailable"},404);
};
chatRuntime.send=(id,message,workflow)=>{window.sends.push({id,message,workflow:workflow??null});return true;};
function Current(){
 const location=useLocation();
 useLayoutEffect(()=>{window.locations.push({path:location.pathname,query:location.search,state:location.state});},[location]);
 return <Routes>
   <Route path="/agents" element={<AgentsPage/>}/>
   <Route path="/workflows" element={<WorkflowsPage/>}/>
   <Route path="/chat" element={<ChatView conversationId={null} onConversationChange={()=>{}}/>}/>
 </Routes>;
}
const start=window.location.search==="?agents"?"/agents":"/workflows";
createRoot(document.getElementById("root")).render(<MemoryRouter initialEntries={[start]}><Current/></MemoryRouter>);
`;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>html,body,#root{height:100%;width:100%;margin:0}</style><div id="root"></div><script type="module" src="/__official.tsx"></script></html>';
const sock=temporaryPort();await new Promise(r=>sock.listen(0,"127.0.0.1",r));const port=sock.address().port;await new Promise(r=>sock.close(r));
assert(![5173,19958,19959].includes(port));
const server=await createServer({root,define:{"import.meta.env.VITE_CONTROL_SESSION_TOKEN":JSON.stringify(crypto.randomUUID())},logLevel:"error",server:{host:"127.0.0.1",port,strictPort:true,watch:null,hmr:false},plugins:[{
 name:"isolated-official",resolveId(id){if(id==="/__official.tsx")return id;}, load(id){if(id==="/__official.tsx")return body;},
 configureServer(s){s.middlewares.use(async(req,res,next)=>{
  if(!req.url.startsWith("/__demo"))return next();
  res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));
 });}
}]});
let browser,page;
const report={scope:"React pages and ChatView with synthetic API responses and intercepted chatRuntime.send. No model or tool execution.",port,status:"FAIL",errors:[],steps:[],geometry:[]};
try{
 await server.listen();
 const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
 browser=await chromium.launch({executablePath:exe,headless:true});
 page=await browser.newPage({viewport:{width:1386,height:790}});
 const base="http://127.0.0.1:"+port;
 await page.route("**/*",route=>route.request().url().startsWith(base+"/")?route.continue():route.abort());
 page.on("pageerror",e=>{console.log("page error",e.stack);report.errors.push(e.message);});
 page.setDefaultTimeout(25000);
 const button=(region,name)=>region.getByRole("button",{name,exact:true});
 const open=async name=>{await page.goto(base+"/__demo?"+name);await page.waitForFunction(()=>window.locations?.length>0,{},{timeout:50000});};
 const shot=name=>page.screenshot({path:join(output,name+".png"),animations:"disabled"});
 const workflow=page.getByRole("region",{name:"官方默认工作流"}),team=page.getByRole("region",{name:"官方智能体团队"});
 const verifyWidths=async(kind,region)=>{
   for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]){
    await page.setViewportSize({width,height});await region.scrollIntoViewIfNeeded();await page.waitForTimeout(120);
    const geometry=await region.evaluate(root=>{
      const b=root.getBoundingClientRect();
      const controls=[...root.querySelectorAll("button")].map(el=>[el.innerText.trim(),el.getBoundingClientRect()]);
      return {window:window.innerWidth,page:document.documentElement.scrollWidth,left:b.x,right:b.right,panelWidth:b.width,overflows:controls.filter(([,r])=>r.left<b.x-1||r.right>b.right+1||r.left<-1||r.right>innerWidth+1).map(([t])=>t), scroll:root.scrollWidth-root.clientWidth};
    });
    report.geometry.push({kind,width,height,...geometry});
    if(width===1386||width===390)await shot(kind+"-"+width);
   }
   await page.setViewportSize({width:1386,height:790});
 };
 await open("workflows");await workflow.waitFor();await verifyWidths("workflows",workflow);
 const routes=[["自动分配","react-default","main"],["查证资料","research","1"],["文档交付","doc-generate","2"],["代码审查","code-review","3"],["团队协作","multi-agent","0"]];
 for(const [title,id,owner] of routes){
   await button(workflow,title).click();
   assert.equal(await button(workflow,title).getAttribute("aria-pressed"),"true");
   assert.equal(await workflow.locator("ol li").count(),4);
   assert.equal(await workflow.locator(".yl-portrait").getAttribute("data-member"),owner);
   assert(await button(workflow,id==="react-default"?"开始对话":"本轮使用").isEnabled());
 }
 report.steps.push("all five workflow tabs, four steps, owners");
 await button(workflow,"自动分配").click();
 await button(workflow,"开始对话").click();
 await page.waitForFunction(()=>window.locations.at(-1)?.path==="/chat");
 assert.equal(await page.evaluate(()=>window.locations.at(-1).state),null);
 await open("workflows");await page.getByRole("tab",{name:"模板工作流"}).click();
 await button(page,"仅下一条消息使用 文档交付").click();
 await button(page,"取消本次模板 文档交付").waitFor();
 assert(await page.evaluate(()=>window.locations.some(l=>l.state?.oneTurnWorkflow?.id==="doc-generate")));
 report.steps.push("auto starts without override and legacy templates use oneTurnWorkflow");
 await open("agents");await team.waitFor();
 await page.waitForFunction(()=>document.querySelectorAll(".yl-members .yl-portrait[data-ready]").length===4);
 await verifyWidths("agents",team);
 const portraits=await team.locator(".yl-portrait").evaluateAll(nodes=>nodes.map(node=>{
   const pixels=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
   let ink=0,checksum=0;
   for(let i=0;i<pixels.length;i+=4){
     if(pixels[i+3])ink++;
     checksum=(Math.imul(31,checksum)+pixels[i]*5+pixels[i+1]*3+pixels[i+2])>>>0;
   }
   return {id:node.dataset.member,ink,checksum,size:node.width};
 }));
 report.portraits=portraits;
 assert.equal(portraits.length,4);assert.equal(new Set(portraits.map(p=>p.checksum)).size,4);
 assert(portraits.every(p=>p.ink>1000&&p.size>=128));
 for(const [i,name] of ["小涟","知澜","墨绫","星枢"].entries()){
   await team.locator(".yl-members button").filter({hasText:name}).click();
   await page.locator(".persona-editor-heading .yl-portrait[data-member='"+i+"']").waitFor();
 }
 report.steps.push("four distinct portraits loaded, team member selects corresponding profile");
 await button(team,"请团队回答一次").click();
 await page.waitForFunction(()=>window.locations.some(l=>l.path==="/chat"&&l.state?.oneTurnWorkflow?.id==="multi-agent"));
 await button(page,"取消本次模板 忆涟协作组").waitFor();
 report.steps.push("team to actual ChatView");
 await shot("team-chat");
 await button(page,"取消本次模板 忆涟协作组").click();
 assert.equal(await page.getByRole("button",{name:/取消本次模板/}).count(),0);
 report.steps.push("cancel one-turn team preset in actual ChatView");
 await open("workflows");await button(workflow,"查证资料").click();await button(workflow,"本轮使用").click();
 await button(page,"取消本次模板 查证资料").waitFor();
 report.locations=await page.evaluate(()=>window.locations);
 assert.equal(report.locations.at(-1).state?.oneTurnWorkflow,undefined);
 await shot("research-chat");
 const composer=page.locator("textarea:visible").first();
 await composer.fill("示例问题一");await composer.press("Enter");
 await page.waitForFunction(()=>window.sends.length===1);
 await button(page,"取消本次模板 查证资料").waitFor({state:"detached"});
 await composer.fill("示例问题二");await composer.press("Enter");
 await page.waitForFunction(()=>window.sends.length===2);
 report.sends=await page.evaluate(()=>window.sends);
 assert.deepEqual(report.sends.map(v=>v.workflow),["research",null]);
 assert(!(await page.evaluate(()=>window.requests.some(([method,url])=>method==="POST"&&url.includes("/activate")))));
 report.steps.push("one-turn template consumed once, following send automatically routed");
 await open("workflows");await workflow.waitFor();
 await page.evaluate(()=>window.failWorkflows=true);
 await page.getByRole("tab",{name:"模板工作流"}).click();
 await page.getByRole("tab",{name:"运行工作流"}).click();
 await button(workflow,"文档交付").click();
 await button(workflow,"重试").waitFor();
 assert(await button(workflow,"本轮使用").isDisabled());
 await page.evaluate(()=>{window.failWorkflows=false;window.missingWorkflow="doc-generate";});
 await button(workflow,"重试").click();
 await workflow.getByText("当前档案缺少这个官方流程。").waitFor();
 assert(await button(workflow,"本轮使用").isDisabled());
 await button(workflow,"代码审查").click();
 assert(await button(workflow,"本轮使用").isEnabled());
 report.steps.push("missing template, failed API, retry and recovery");
 await open("agents");await team.waitFor();
 await button(page,"新建智能体").click();
 const picker=page.getByRole("region",{name:"角色可用工具"});
 await button(picker,"对话与计划").click();
 assert.equal(await button(picker,"对话与计划").getAttribute("aria-pressed"),"true");
 assert(await button(picker,"图片理解与生成").isDisabled());
 await page.keyboard.press("Escape");
 report.steps.push("new role selects a tool group, unavailable image group disabled");
 assert.deepEqual(report.errors,[]);
 assert(!report.geometry.some(r=>r.overflows.length||r.scroll>2||r.page>r.window+2),"layout overflow");
 report.status="PASS";
}catch(e){
 report.error=String(e);
 if(page){await page.screenshot({path:join(output,"failure.png")}).catch(()=>{});report.trace=await page.evaluate(()=>({requests:window.requests,locations:window.locations,sends:window.sends})).catch(()=>null);}
 throw e;
}finally{
 await writeFile(join(output,"summary.json"),JSON.stringify(report,null,2));
 await browser?.close();await server.close();
 console.log(report.status,report.steps);
}