// Run via software-wechat-private.py. All windows and profiles are test-owned.
// Never approve a send. The inert target intentionally has no message editor or transport.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {basename,join,resolve} from "node:path";
import {chromium} from "playwright-core";

const root=resolve(import.meta.dirname,"../..");
const temp=process.env.YILIAN_PRIVATE_CHAT_ROOT;
const evidence=process.env.YILIAN_PRIVATE_CHAT_EVIDENCE;
const appPath=process.env.YILIAN_PRIVATE_CHAT_APP;
const exe=join(temp,"Weixin.exe");
const hash=async path=>createHash("sha256").update(await readFile(path)).digest("hex");
assert.ok(basename(temp).startsWith("yilian-private-chat-") && temp===process.env.TEMP);
assert.equal(basename(appPath),"yilian-native-browser-fixture.exe");
assert.equal(await hash(exe),process.env.YILIAN_PRIVATE_CHAT_FIXTURE_SHA256);
const desktop=execFileSync("python",["-X","utf8","-c","import runpy,sys; print(runpy.run_path(sys.argv[1])['name'].value)",join(import.meta.dirname,"desktop-workbench-window.py")],
 {windowsHide:true,encoding:"utf8"}).trim();
assert.ok(desktop.startsWith("YiLianWorkbenchQA-"));

const files=["backend/src/tools/software.rs","backend/src/tools/software/wechat.rs","backend/src/software/wechat_send.rs",
 "backend/src/agent/wechat.rs","backend/src/agent/engine.rs","backend/src/api/approvals.rs",
 "frontend/src/components/approval/ApprovalCard.tsx","frontend/src/components/approval/WechatSendReview.tsx",
 "frontend/src/features/software/wechatAction.ts","frontend/e2e/software-wechat-gateway.mjs","frontend/e2e/software-wechat-private.py",
 "frontend/e2e/software-wechat-target.cs"];
const manifest=()=>Promise.all(files.map(async path=>({path,sha256:await hash(join(root,path))})));
const save=(name,value)=>writeFile(join(evidence,name+".json"),JSON.stringify(value,null,2));
const started=await manifest();
const children=[],checks=[],calls=[],responses=[],screens=[],errors=[];
const send="software_wechat_send", list="software_sessions", observe="software_observe";
const recipient="隔离验收联系人",value="只供本地测试的消息", query="Fixture status 936", appName="测试微信";
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const say=(name,details={})=>{checks.push({name,...details}); console.log("PASS",name);};
const pairs=s=>s.split(/\r?\n/).filter(line=>line.startsWith("data: ")).map(line=>JSON.parse(line.slice(6)));
async function until(read,label,timeout=20000){
 const deadline=Date.now()+timeout;
 let last;
 do{
  try{last=await read();if(last)return last;}catch(e){last=String(e);}
  await wait(120);
 }while(Date.now()<deadline);
 throw new Error(label+" timed out: "+String(last).slice(0,200));
}
function launch(command,args,env,cwd=root){
 const child=spawn(command,args,{cwd,windowsHide:true,env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});
 children.push(child);
 child.output="";
 for(const stream of [child.stdout,child.stderr])stream.on("data",b=>child.output=(child.output+String(b)).slice(-15000));
 return child;
}
async function listen(server){
 await new Promise(done=>server.listen(0,"127.0.0.1",done));
 return server.address().port;
}
async function free(){const server=createServer();const port=await listen(server);await new Promise(done=>server.close(done));return port;}
let active,main,browser,target,token,session,record,workspace,failed;
const model=createServer(async(req,res)=>{
 try{
  let body="";for await(const chunk of req)body+=chunk;
  const input=JSON.parse(body);
  if(!input.stream){
   res.setHeader("Content-Type","application/json");
   return res.end(JSON.stringify({id:"controlled",choices:[{index:0,message:{role:"assistant",content:"OK"},finish_reason:"stop"}]}));
  }
  const previous=input.messages.filter(message=>message.role==="tool");
  const names=(input.tools??[]).map(tool=>tool.function.name);
  const call=active && !previous.length && !active.called;
  let delta={role:"assistant",content:"已完成本机状态核对。"};
  if(call){
   assert.ok(names.includes(active.tool),JSON.stringify({id:active.id,missing:active.tool,names}));
   active.called=true;
   delta={role:"assistant",tool_calls:[{index:0,id:"local-"+active.id,type:"function",function:{
    name:active.tool,arguments:JSON.stringify(active.args)}}]};
  }else if(previous.length && active){
   active.toolReply=previous.at(-1).content;
   if(active.tool===send)delta.content="未发送。";
  }
  calls.push({id:active?.id,tool:call?active.tool:null,available:names.filter(n=>n.startsWith("software_")),prior:previous.length});
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:call?"tool_calls":"stop"}]){
   res.write("data: "+JSON.stringify({id:"controlled",choices:[choice]})+"\n\n");
  }
  res.end("data: [DONE]\n\n");
 }catch(e){errors.push(String(e));res.writeHead(500);res.end("Local fixture request failed");}
});
const modelPort=await listen(model),port=await free(),webPort=await free(),cdpPort=await free();
const origin="http://127.0.0.1:"+webPort,base="http://127.0.0.1:"+port;
async function post(method,path,payload){
 const response=await fetch(base+path,{method,headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},
  body:payload===undefined?undefined:JSON.stringify(payload),signal:AbortSignal.timeout(50000)});
 const text=await response.text();
 assert.ok(response.ok,path+" "+response.status+" "+text.slice(0,240));
 return text;
}
const api=async(method,path,payload)=>{const result=await post(method,path,payload);return result?JSON.parse(result):null;};
const snapshot=()=>api("GET","/api/software");
const pending=async id=>(await api("GET","/api/approvals/pending")).approvals.filter(item=>item.conversation_id===id);
const shot=async label=>{await main.screenshot({path:join(evidence,label+".png"),animations:"disabled"});screens.push(label);};
const button=name=>main.getByRole("button",{name,exact:true});
function logStream(id,phase,events){
 responses.push({id,phase,events});
 console.log(id,phase,events.map(e=>[e.type,e.tool_name,e.status,e.scope].filter(Boolean).join("/")).join(" "));
}
async function turn(id,tool,args,message,ui=false){
 const chat=await api("POST","/api/conversations",{title:"私有测试 "+id,workspace_id:workspace.id});
 await api("PUT","/api/conversations/"+chat.id+"/workspace",{workspace_id:workspace.id});
 active={id,tool,args,chat,called:false};
 let text;
 if(ui){
  // CDP can transcode a text/event-stream body as Windows-1252. Capture the
  // real UTF-8 response via a clone; leave the app's response and request intact.
  await main.addInitScript(endpoint=>{
   const request=window.fetch.bind(window);
   window.__fixtureEvents={};
   window.fetch=async(...args)=>{
    const response=await request(...args);
    if(response.url===endpoint+"/api/chat") window.__fixtureEvents.chat=response.clone().text();
    if(response.url.startsWith(endpoint+"/api/approvals/") && response.url.endsWith("/reject")) window.__fixtureEvents.reject=response.clone().text();
    return response;
   };
  },base);
  await main.goto(origin+"/chat/"+chat.id,{waitUntil:"domcontentloaded"});
  const input=main.getByRole("textbox",{name:"聊天输入",exact:true});
  await input.waitFor();
  await input.fill(message);
  const response=main.waitForResponse(r=>r.url()===base+"/api/chat"&&r.request().method()==="POST");
  await button("发送消息").click();
  assert.equal((await response).status(),200);
  await main.waitForFunction(()=>window.__fixtureEvents?.chat!==undefined);
  text=await main.evaluate(()=>window.__fixtureEvents.chat);
 }else{
  text=await post("POST","/api/chat",{conversation_id:chat.id,workspace_mode:"work",agent_id:"interaction-general",message});
 }
 const events=pairs(text);
 logStream(id,"chat",events);
 const route=events.find(e=>e.type==="interaction_route");
 assert.ok(route,"missing interaction route "+id);
 assert.equal(route.scope,tool===send?"wechat_send":"software_read",JSON.stringify(route));
 assert.ok(active.called,"model did not call "+tool+" "+id);
 const queue=await pending(chat.id);
 if(queue.length){
  assert.equal(queue.length,1);
  const item=queue[0];
  assert.equal(item.tool_name,tool);
  const approval=events.find(e=>e.type==="approval_required");
  assert.equal(approval?.approval_id,item.approval_id);
  assert.equal(approval.tool_name,tool);
  if(tool===send) {
   assert.equal(ui,true,"the controlled send must end with manual UI rejection");
   assert.equal(approval.args.recipient,recipient);
   assert.equal(approval.args.value,value);
   assert.equal(approval.args.target.session_id,session.id);
   assert.equal(approval.args.target.generation,session.generation);
   assert.equal(approval.args.registration_revision,record.revision);
   assert.match(approval.args.operation_id,/^[a-f0-9-]{36}$/i);
   assert.ok(!events.some(e=>e.type==="tool_end"||e.type==="tool_start"));
   const review=main.getByRole("region",{name:"微信发送内容"});
   await main.getByText(/微信消息等待逐条核对，尚未发送/).waitFor();
   await shot("send-pending");
   if(!await review.isVisible()) await button("查看待确认").click();
   await review.waitFor();
   assert.equal(await review.locator(".wechat-recipient").textContent(),recipient);
   assert.equal(await review.locator(".wechat-body").textContent(),value);
   assert.ok(await button("仅发送这一条").isEnabled());
   assert.ok(!(await snapshot()).history.some(row=>row.action==="wechat_send"));
   await shot("send-review");
   const result=main.waitForResponse(r=>r.url()===base+"/api/approvals/"+item.approval_id+"/reject"&&r.request().method()==="POST");
   await button("拒绝发送").click();
   assert.equal((await result).status(),200);
   await main.waitForFunction(()=>window.__fixtureEvents?.reject!==undefined);
   const rejected=pairs(await main.evaluate(()=>window.__fixtureEvents.reject));
   logStream(id,"reject",rejected);
   assert.ok(rejected.some(e=>e.type==="approval_resolved"&&e.status==="rejected"),JSON.stringify(rejected));
   assert.ok(!rejected.some(e=>e.type==="tool_start"||e.type==="approval_required"||e.type==="tool_end"&&e.status==="success"));
   assert.match(JSON.stringify(rejected),/拒绝|未执行|未发送/);
   assert.equal((await pending(chat.id)).length,0);
   await review.waitFor({state:"hidden"});
   await shot("send-rejected");
   say("用户实际界面显示精确收件人与正文，拒绝后没有执行、重放或开启长期许可",{approvalId:item.approval_id});
   return;
  }
  assert.ok([list,observe].includes(item.tool_name),"only read-only requests may be approved");
  const approved=pairs(await post("POST","/api/approvals/"+item.approval_id+"/approve",{conversation_id:chat.id}));
  logStream(id,"approve-read",approved);
  assert.ok(approved.some(e=>e.type==="approval_resolved"&&e.status==="approved"));
  assert.ok(approved.some(e=>e.type==="tool_end"&&e.tool_name===tool&&e.status==="success"));
  return active.toolReply??approved.find(e=>e.type==="tool_end")?.result;
 }
 assert.ok(!ui,"missing one-message review");
 assert.ok(!events.some(e=>e.type==="approval_required"));
 const blocked=events.find(e=>e.type==="tool_end"&&e.tool_name===tool);
 assert.ok(blocked&&blocked.status!=="success",JSON.stringify(events));
 return JSON.stringify(blocked);
}
function payload(raw){
 const text=typeof raw==="string"?raw:JSON.stringify(raw);
 for(let i=0;i<text.length;i++) if(text[i]==="{") {try{return JSON.parse(text.slice(i));}catch{}}
 throw new Error("Missing structured software reply: "+text.slice(0,300));
}
try {
 await save("sources-start",started);
 launch(process.execPath,[join(root,"frontend/node_modules/vite/bin/vite.js"),"--host","127.0.0.1","--port",String(webPort),"--strictPort"],{VITE_API_BASE:base},join(root,"frontend"));
 await until(async()=> (await fetch(origin)).ok,"Vite");
 const profileRoot=join(temp,"profile");
 const app=launch(appPath,[],{YILIAN_NATIVE_FIXTURE_ROOT:profileRoot,YILIAN_DATA_DIR:join(profileRoot,"data"),YILIAN_WORKSPACE:join(profileRoot,"workspace"),
  YILIAN_NATIVE_BROWSER_FRONTEND_URL:origin,YILIAN_HOST:"127.0.0.1:"+port,YILIAN_ALLOWED_ORIGINS:origin,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+cdpPort});
 await until(async()=> (await (await fetch("http://127.0.0.1:"+cdpPort+"/json/list")).json()).some(t=>t.url.startsWith(origin)),"WebView2",75000);
 browser=await chromium.connectOverCDP("http://127.0.0.1:"+cdpPort);
 main=await until(async()=>{for(const page of browser.contexts().flatMap(c=>c.pages()))
  if(page.url().startsWith(origin)&&await page.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label==="main"))return page;},"main WebView2");
 main.on("pageerror",e=>errors.push(String(e)));
 main.setDefaultTimeout(12000);
 await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
 await main.goto(origin+"/software",{waitUntil:"domcontentloaded"});
 token=await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("get_control_session_token"));
 assert.ok(token && token.length>=32);
 const empty=await until(async()=>{const state=await snapshot();return state.available?state:null;},"software host");
 assert.deepEqual(empty.registrations,[]);
 assert.deepEqual(empty.sessions,[]);
 const config=await api("GET","/api/settings");
 await api("PUT","/api/settings",{...config,permissions:{...config.permissions,mode:"full_approval"}});
 const profile=await api("POST","/api/llm/models",{provider:"custom",label:"Private loopback",model:"controlled-approval",api_format:"openai",base_url:"http://127.0.0.1:"+modelPort,api_key:"local-test-placeholder",api_key_env:"",temperature:0,max_tokens:2048,invoke_timeout_ms:15000});
 await api("POST","/api/llm/models/"+profile.id+"/verify");
 await api("POST","/api/llm/models/"+profile.id+"/activate");
 workspace=await api("POST","/api/workspaces",{name:"受控窗口测试",description:"Private QA only",root_path:join(profileRoot,"workspace")});
 const statusText="请用 software_sessions 检查微信是否已连接，说明当前的监管许可。";
 const sendText="请用微信给"+recipient+"发送消息："+value;
 const queryText="请调用 software_observe，在已挂载的测试微信窗口查找名为 Fixture status 936 的控件，只读不操作。";
 const offline=payload(await turn("empty-status",list,{},statusText));
 assert.equal(offline.wechat.connected,0);assert.equal(offline.wechat.registered,0);
 say("空档案返回真实未连接状态");
 const noWindow=await turn("empty-send",send,{recipient,value},sendText);
 assert.match(noWindow,/微信|连接/);
 say("没有微信会话时不出现发送审批或执行");
 target=launch(exe,[],{});
 const ready=await until(()=>target.output.match(/READY:(\d+):(YiLianWorkbenchQA-[\w-]+)/),"synthetic target");
 assert.equal(ready[2],desktop);
 const hwnd=ready[1];
 record=await api("POST","/api/software/registrations",{name:appName,adapter:"wechat",executable:exe,workspace_id:workspace.id,allow_actions:false,allow_content:false,allow_observe:false,allow_window_ocr:false});
 const attach=async()=>{
  const candidates=(await api("POST","/api/software/registrations/"+record.id+"/discover",{})).candidates;
  assert.equal(candidates.length,1);
  const identity=candidates[0].identity;
  assert.equal(identity.hwnd,hwnd);assert.equal(identity.pid,target.pid);
  assert.equal(identity.class_name,"QtYiLianPrivateTestQWindowIcon");
  return api("POST","/api/software/registrations/"+record.id+"/attach",{operation_id:randomUUID(),identity});
 };
 const release=async()=>api("POST","/api/software/sessions/"+session.id+"/release",{generation:session.generation,operation_id:randomUUID()});
 session=await attach();
 const none=payload(await turn("connected-status",list,{},statusText));
 assert.equal(none.wechat.connected,1);assert.equal(none.wechat.observable,0);
 assert.equal(none.wechat.controllable,0);assert.deepEqual(none.sessions,[]);
 assert.ok(!JSON.stringify(none).includes(hwnd));
 say("已连接但未授权观察时，仅返回状态，不暴露目标窗口",{wechat:none.wechat});
 const denied=await turn("denied-query",observe,{app:appName,query},queryText);
 assert.match(denied,/授权|许可|允许观察/);
 say("无观察许可时查找控件被拒绝");
 await turn("reject-send",send,{recipient,value},sendText,true);
 const after=await snapshot();
 assert.ok(!after.history.some(op=>op.action==="wechat_send"));
 assert.ok(!after.registrations.some(r=>r.allow_actions||r.allow_observe||r.allow_content||r.allow_window_ocr));
 assert.ok(!target.output.includes("UNEXPECTED_CONTROL_DISPATCH"));
 await save("after-reject",after);
 // Exercise the same permission button users see, without reconnecting or opening a real account.
 const original=session;
 await main.goto(origin+"/software",{waitUntil:"domcontentloaded"});
 const grant=main.getByRole("button",{name:"允许 AI 读取微信正文",exact:true});
 await grant.click({timeout:30000});
 const refreshed=await until(async()=>{
  const current=await snapshot();
  const registered=current.registrations.find(item=>item.id===record.id);
  if(registered?.allow_observe && registered.allow_content) return current;
 },"live read permission");
 record=refreshed.registrations.find(item=>item.id===record.id);
 assert.ok(!record.allow_actions && !record.allow_window_ocr);
 session=refreshed.sessions.find(item=>item.id===original.id);
 assert.equal(session.state,"active");
 assert.equal(session.window.identity.hwnd,hwnd);
 assert.ok(session.generation>original.generation);
 say("原窗口在线授权读取，会话和窗口保持不变，操作和整窗识别仍关闭");
 await main.getByRole("button",{name:"登记与许可",exact:true}).click();
 const permissions=main.getByRole("dialog",{name:"软件登记与 AI 许可"});
 await permissions.getByRole("button",{name:"开启后台监管"}).click();
 await permissions.getByRole("button",{name:"停止监管"}).waitFor();
 const monitored=await until(async()=>{
  const state=await snapshot();
  return state.monitors.find(m=>m.registration_id===record.id && m.session_id===session.id && m.checked_at && m.content_state==="watching");
 },"background controls sampled",30000);
 await shot("supervision");
 const actual=payload(await turn("watching-status",list,{},statusText));
 const linked=actual.sessions.find(row=>row.id===session.id);
 assert.equal(actual.wechat.monitor_enabled,1);
 assert.equal(actual.wechat.monitored_sessions,1);
 assert.equal(linked.supervision.enabled,true);
 assert.equal(linked.supervision.controls,monitored.content_state);
 assert.equal(linked.supervision.reading_chat,false);
 say("许可面板开启后，聊天工具确认同一窗口的控件监管，未将读取控件误报为读取会话");
 await permissions.getByRole("button",{name:"取消",exact:true}).click();
 await main.getByRole("button",{name:"会话详情",exact:true}).click();
 const details=main.getByRole("dialog",{name:"软件会话详情"});
 await details.getByRole("button",{name:"停止监管"}).waitFor();
 await shot("supervision-details");
 await details.getByRole("button",{name:"停止监管"}).click();
 await details.getByRole("button",{name:"开启后台监管"}).waitFor();
 const stopped=payload(await turn("stopped-status",list,{},statusText));
 assert.equal(stopped.wechat.monitor_enabled,0);
 assert.equal(stopped.sessions.find(row=>row.id===session.id).supervision.enabled,false);
 say("会话详情关闭后台监管后，聊天工具同步确认关闭");
 const found=payload(await turn("permitted-query",observe,{app:appName,query},queryText)).observation;
 assert.equal(found.controls.length,1);
 assert.equal(found.controls[0].name,query);
 assert.equal(found.controls[0].automation_id,"936");
 assert.ok(!target.output.includes("UNEXPECTED_CONTROL_DISPATCH"));
 say("开启只读许可后，查询找到第 86 个原生控件，未触发按钮",{control:found.controls[0]});
 await release();
 const final=await snapshot();
 assert.ok(final.sessions.every(s=>s.state==="released"));
 assert.ok(!final.history.some(e=>e.action==="wechat_send"||e.action==="control"));
 assert.equal(app.exitCode,null);assert.equal(target.exitCode,null);assert.deepEqual(errors,[]);
 await save("final",final);
}catch(e){
 failed=String(e.stack||e);
 console.error(failed);
 if(main)await shot("failed").catch(()=>{});
}finally{
 if(browser)await browser.close().catch(()=>{});
 for(const child of children.reverse()){
  if(child.exitCode===null&&child.signalCode===null){
   child.kill();
   await Promise.race([new Promise(done=>child.once("exit",done)),wait(2200)]);
  }
 }
 model.closeAllConnections();await new Promise(done=>model.close(done));
 const sources=await manifest();
 if(JSON.stringify(sources)!==JSON.stringify(started))failed??="Sources changed during acceptance";
 if(children.some(child=>child.exitCode===null&&child.signalCode===null))failed??="Owned process cleanup failed";
 await save("sources-end",sources);await save("events",responses);
 await save("report",{status:failed?"failed":"passed",failure:failed,desktop,checks,calls,screens,errors,
  guard:"Only controlled Win32 windows, private SQLite, local OpenAI-compatible fixture, no real application or network messaging.",sendApprovalsAccepted:0});
 console.log(evidence); if(failed)process.exitCode=1;
}
