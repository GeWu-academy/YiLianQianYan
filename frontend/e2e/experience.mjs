import assert from "node:assert/strict";
const objective="请先列出可用技能，再整理项目汇报提纲";
let continueRequest,stepReady;
const hold = new Promise(done=>continueRequest=done);
const called = new Promise(done=>stepReady=done);
const finished="资料检查已结束。建议从项目目标、核心证据和验收结果三个方面准备汇报。";

export async function respond(body,res) {
  const last=body.messages.findLastIndex(m=>m.role==="user");
  const first=body.messages[last]?.content===objective;
  const tool=body.messages.slice(last+1).find(m=>m.role==="tool");
  if(first&&tool){
    stepReady();
    await hold;
    res.writeHead(400,{"Content-Type":"application/json"});
    res.end(JSON.stringify({error:{message:"测试服务暂时不可用，请稍后继续",code:"invalid_request_error",type:"invalid_request_error"}}));
    return;
  }
  const delta=first?{tool_calls:[{index:0,id:"one-list",type:"function",function:{name:"list_skills",arguments:"{}"}}]}:{content:finished};
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:first?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
}

export async function verifyExperience({page,api,btn,snap,checks,traffic,home,frontendPort,observed}){
  const front="http://127.0.0.1:"+frontendPort;
  const input=page.getByRole("textbox",{name:"聊天输入",exact:true});
  const change=async label=>{
    await btn("切换工作模式").click();
    await page.locator(".composer-option").filter({has:page.getByText(label,{exact:true})}).click();
    await btn("切换工作模式").filter({hasText:label}).waitFor();
  };
  await home();
  await change("聊天");
  await input.fill("请帮我创建文件并写入项目设计要点");
  const suggestion=btn("切换到自动");
  await suggestion.waitFor();await snap("mode",page.locator(".home-composer"));
  await suggestion.click();
  await suggestion.waitFor({state:"hidden"});
  assert.equal(await input.inputValue(),"请帮我创建文件并写入项目设计要点");
  assert.equal(observed.length,0);
  checks.push("聊天模式建议切换，保留草稿，没有自动提交或授权");
  await change("工作");
  await input.fill(objective);
  await input.press("Enter");
  const progress=page.locator(".turn-progress");
  try{
    await progress.waitFor();
    await Promise.race([called,new Promise((_,fail)=>setTimeout(()=>fail(Error("tool not reached")),9500))]);
    await progress.getByText(/正在整理工具结果|正在分析未完成的步骤/).waitFor();
    await snap("running");
  } finally {continueRequest();}
  const id=page.url().split("/").pop();
  const error=page.getByRole("region",{name:"任务执行错误"});
  await error.waitFor();
  await btn("生成续办草稿").waitFor();
  const before=await api("conversations/"+id);
  assert.equal(before.run_status,"failed");
  const toolId=observed.flat().find(m=>m.role==="tool")?.tool_call_id;
  assert(toolId && before.messages.some(m=>m.role==="tool"&&m.tool_call_id===toolId));
  assert(before.execution_history.some(record=>record.toolCallId===toolId && record.name==="list_skills" && record.verificationStatus==="passed"),JSON.stringify(before.execution_history.map(r=>[Object.keys(r),r.name,r.verificationStatus])));
  await snap("recovery",error);
  await page.reload({waitUntil:"domcontentloaded"});
  await btn("生成续办草稿").waitFor();
  await input.fill("保留我的原始意见");
  await btn("生成续办草稿").click();
  await page.waitForFunction(()=>document.querySelector(".composer-textarea")?.value.includes("接着上轮"));
  const next=await input.inputValue();
  assert(next.startsWith("保留我的原始意见"));
  await btn("生成续办草稿").click();
  assert.equal(await input.inputValue(),next);
  assert(!traffic.some(p=>p.endsWith("/rollback")));
  assert.equal(traffic.filter(p=>p==="/api/chat").length,1);
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  await error.scrollIntoViewIfNeeded();
  await snap("recovery-small",error);
  assert(await error.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.setViewportSize({width:1386,height:790});
  await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
  await input.press("Enter");
  await page.getByText(finished,{exact:true}).first().waitFor();
  const after=await api("conversations/"+id);
  assert.equal(after.run_status,"completed");
  assert(before.messages.every(old=>after.messages.some(m=>m.id===old.id)));
  assert.equal(after.messages.filter(m=>m.role==="tool"&&m.tool_call_id===toolId).length,1);
  assert.equal(observed.filter(c=>c.some(m=>m.role==="user"&&m.content===next)).length,1);
  assert(!traffic.some(p=>p.endsWith("/rollback")||p.includes("/approvals/")));
  checks.push("真实工具调用后模拟模型中断，刷新后保留既有步骤，手动发送续办草稿，原历史未回退");
  await btn("跟进这条回答").last().click();
  const follow=page.getByRole("dialog",{name:"交给小涟",exact:true});
  const title=follow.getByRole("textbox");
  await title.waitFor();
  assert.equal(await title.inputValue(),finished);
  await title.fill("跟进项目汇报的验收结果");
  await snap("follow",follow);
  assert.equal((await api("proactive")).goals.length,0);
  await btn("开始跟进").click();
  await btn("查看跟进").click();
  const goal=(await api("proactive")).goals[0];
  const source=after.messages.find(m=>m.content===finished);
  assert.equal(goal.route,"/chat/"+id+"?message="+source.id);
  assert(!goal.automation_id);
  await btn("查看来源").click();
  await page.waitForURL(front+goal.route);
  await page.waitForFunction(id=>document.activeElement.dataset.messageId===id,source.id);
  checks.push("确认后建立关联空间跟进，从动态返回正确原文，无自动委托");
  await page.goto(front+"/settings",{waitUntil:"domcontentloaded"});
  await btn("权限审批").waitFor();
  await snap("settings");
  assert.equal(await btn("高级模型池").count(),0);
  await page.getByText("更多设置",{exact:true}).click();
  await btn("高级模型池").waitFor();
  await page.getByRole("link",{name:"主动陪伴",exact:true}).click();
  await page.getByRole("dialog",{name:"主动设置"}).waitFor();
  checks.push("常用设置直达，展开高级设置，主动陪伴直达设置弹窗");
  return {status:"passed",checks};
}
