import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";

// A real conversation, SQLite, and SSE, with only the model running as a local fixture.
export async function runQuestionReplies({page,frontendPort,backendPort,controlToken,evidenceDir,workspace}) {
  const base="http://127.0.0.1:"+backendPort;
  const api=async(method,path,body)=>{
    const result=await fetch(base+"/api/"+path,{method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},body:body&&JSON.stringify(body)});
    assert.ok(result.ok,path+" "+result.status);
    return result;
  };
  const json=async(...args)=>(await api(...args)).json();
  const first={title:"这份方案主要给谁看？",kind:"single_choice",allow_text:true,options:[
    {id:"clients",label:"客户",description:"介绍实际效果和使用场景"},
    {id:"team",label:"项目组",description:"列出优先级、分工和交付时间"},
    {id:"review",label:"评审老师",description:"突出设计思路和验证过程"},
  ]};
  const second={title:"还有哪些内容需要特别强调？",kind:"text",allow_text:true};
  const fixed={...first,allow_text:false,options:Array.from({length:6},(_,i)=>({id:String(i),label:"方向 "+(i+1),description:"说明".repeat(30)}))};
  const prompt="帮我写一份项目方案，请先向我确认需求";
  const approvalPrompt="请写入审批测试文件";
  const approvalFile=join(workspace,"approval-required.txt");
  const checks=[],answers=[];
  const provider=createServer(async(req,res)=>{
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    const messages=JSON.parse(Buffer.concat(chunks)).messages;
    const user=messages.find(m=>m.role==="user")?.content;
    if (user==="请帮我整理这次设计访谈的发现") {
      const content="这次走访发现，同学们需要在路途中找到安静的停靠点。\n\n".repeat(24)+
        "访谈里提到的旧车站旁，有一座沿河书屋，下午四点以后适合去看落日。\n\n"+
        "下一步可以复核地图上的位置与实际步行距离。\n\n".repeat(18);
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.end("data: "+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n");
      return;
    }
    const results=messages.filter(m=>m.role==="tool"&&m.tool_call_id?.startsWith("question-"));
    const question=results.length===0?(user==="选择方向"?fixed:first):results.length===1?second:null;
    if(results.length)answers.push(JSON.parse(results.at(-1).content));
    const tool=user===approvalPrompt
      ? {name:"write_file",arguments:JSON.stringify({path:approvalFile,content:"普通回答不能代替审批"})}
      : {name:"ask_user",arguments:JSON.stringify(question)};
    const delta=question?{tool_calls:[{index:0,id:"question-"+results.length,type:"function",function:tool}]}:{content:"已按你的两次补充整理好方案。\n\n**项目组关注的重点**是风险和成本。请在 `Q3` 开始前核对预算、交付时间和人员分工。\n\n**下一步**可以把关键结论放在开头，在[评审记录](https://example.com/notes)中保留依据，方便团队回看。"};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:question?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  provider.listen(0,"127.0.0.1");await once(provider,"listening");
  try {
    const settings=await json("GET","settings");
    await json("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"question-fixture",base_url:"http://127.0.0.1:"+provider.address().port,api_key_env:"YILIAN_QUESTION_FIXTURE_KEY",api_key_ref:null}});
    const start=async message=>{
      const {id}=await json("POST","conversations",{title:message});
      const stream=await (await api("POST","chat",{conversation_id:id,message,workspace_mode:"work"})).text();
      assert.match(stream,/user_input_required/);
      return id;
    };
    const id=await start(prompt);
    if(process.argv.includes("--everyday")){
      const {runEveryday}=await import("./everyday.mjs");
      return await runEveryday({page,frontendPort,workspace,evidenceDir,api,json,id,prompt,approvalPrompt,approvalFile});
    }
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(45000);
    const go=async id=>page.goto("http://127.0.0.1:"+frontendPort+"/chat/"+id,{waitUntil:"domcontentloaded"});
    const card=page.getByRole("region",{name:"需要补充信息"});
    const button=name=>card.getByRole("button",{name,exact:true});
    const shoot=name=>page.screenshot({path:join(evidenceDir,name+".png"),animations:"disabled"});
    const pending=async id=>(await json("GET","conversations/"+id+"/inputs"))[0];
    const initial=await pending(id);
    const requests=[];
    page.on("request",req=>{if(req.method()==="POST")requests.push(new URL(req.url()).pathname)});
    await go(id);await card.getByText(first.title,{exact:true}).waitFor();
    await page.locator(".history-needs-reply").first().waitFor();
    await shoot("question");
    assert.equal(await page.locator(".conversation-composer").getByRole("region",{name:"需要补充信息"}).count(),1);
    await card.getByRole("radio",{name:/项目组/}).check();
    await card.getByRole("textbox").fill("简短一些");
    await button("收起问题").click();
    await page.getByRole("button",{name:"展开问题"}).click();
    await button("另开任务").click();
    const composer=page.getByRole("textbox",{name:"聊天输入",exact:true});
    await composer.fill("暂存的另一件事");
    await page.getByRole("button",{name:"返回回答"}).click();
    await button("另开任务").click();
    assert.equal(await composer.inputValue(),"暂存的另一件事");
    await page.getByRole("button",{name:"返回回答"}).click();
    assert.equal(await card.getByRole("textbox").inputValue(),"简短一些");
    checks.push("问题可收起，回答和另开任务各自保留草稿");
    await page.getByRole("button",{name:"今日计划",exact:true}).click();
    await page.waitForURL("**/today"); await page.goBack({waitUntil:"domcontentloaded"});
    await card.waitFor();assert(await card.getByRole("radio",{name:/项目组/}).isChecked());
    assert.equal(await card.getByRole("textbox").inputValue(),"简短一些");
    await shoot("choice");
    await button("回答并继续").click();
    await card.getByText(second.title,{exact:true}).waitFor();
    const follow=await pending(id);
    assert.equal(follow.run_id,initial.run_id);assert.notEqual(follow.question_id,initial.question_id);
    assert.equal(await card.getByRole("textbox").inputValue(),"");
    checks.push("切换页面保留草稿，单选和说明一起提交，下一问沿用原轮次");
    const field=card.getByRole("textbox");
    await field.fill("风险和成本");
    await field.dispatchEvent("keydown",{key:"Enter",isComposing:true,bubbles:true});
    await field.press("Shift+Enter");await field.pressSequentially("Q3");
    assert.equal(await field.inputValue(),"风险和成本\nQ3");
    await shoot("text");
    await field.press("Enter");
    await page.getByText("已按你的两次补充整理好方案。",{exact:true}).first().waitFor();
    assert.deepEqual(answers,[{option_id:"team",text:"简短一些"},{option_id:null,text:"风险和成本\nQ3"}]);
    assert.equal(requests.filter(path=>path.endsWith("/answer")).length,2);
    assert.ok(!requests.some(p=>p.endsWith("/lanes")||p==="/api/chat"||p.includes("/approvals/")));
    assert.equal((await json("GET","conversations/"+id)).run_status,"completed");
    await page.reload({waitUntil:"domcontentloaded"});await page.locator(".reply-receipt").nth(1).waitFor();
    assert.match(await page.locator(".reply-receipt").first().innerText(),/项目组/);
    assert.match(await page.locator(".reply-receipt").last().innerText(),/风险和成本/);
    await shoot("completed");
    const renamedTitle = "项目方案评审";
    await json("PUT","conversations/"+id,{title:renamedTitle});
    const { checkTextSelection, checkSelectionActions }=await import("./text-selection.mjs");
    checks.push(await checkTextSelection(page,evidenceDir));
    await checkSelectionActions({page,composer,shoot,checks,requests});
    const sent = page.waitForRequest(request => request.method()==="POST" && new URL(request.url()).pathname==="/api/chat");
    await composer.press("Enter");
    assert.equal((await sent).postDataJSON().message,"> 成本和风险\n\n请展开说明");
    await page.locator(".composer-quotes").waitFor({state:"hidden"});
    await page.locator(".conversation-message-user").filter({hasText:"成本和风险"}).waitFor();
    const folded=page.locator(".sent-quotes");
    assert.equal(await folded.locator("blockquote").isVisible(),false);
    await folded.locator("summary").click();
    assert.equal(await folded.locator("blockquote").innerText(),"成本和风险");
    await folded.locator("summary").click();
    await shoot("quote-sent");
    const stored = await json("GET","conversations/"+id);
    assert.ok(stored.messages.some(m=>m.role==="user"&&m.content==="> 成本和风险\n\n请展开说明"));
    assert.equal(stored.title,renamedTitle);
    await page.locator(".chat-shell-header").getByText(renamedTitle,{exact:true}).waitFor();
    checks.push("手动发送后核对请求和历史记录，引用和草稿各出现一次，保留已重命名的标题");
    checks.push("中文输入法与换行、原轮次继续、历史问答读回、未开并行任务或触发审批");
    const {id:stopId}=await json("POST","conversations",{title:"选择方向"});
    await json("PUT","conversations/"+stopId+"/mode",{mode:"work"});
    await go(stopId);
    await composer.fill("选择方向");await composer.press("Enter");await card.waitFor();
    await page.setViewportSize({width:640,height:480});
    assert.equal(await card.getByRole("radio").count(),6);
    assert(await button("回答并继续").isDisabled());
    await card.getByRole("radio").last().check();
    await shoot("compact");await button("停止本轮").click();await card.waitFor({state:"hidden"});
    assert.equal((await json("GET","conversations/"+stopId)).run_status,"cancelled");
    assert.equal(await pending(stopId),undefined);
    checks.push("从聊天框提交后实时出现追问，紧凑窗口可选第六项，停止后原轮次取消");

    const customId=await start("自定义回答");
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    await go(customId);await card.waitFor();
    await card.getByRole("radio").first().check();
    await button("清除选择").click();
    await field.fill("给学校社团看");
    const before=await pending(customId);
    const target="**/api/conversation-inputs/"+before.question_id+"/answer";
    await page.route(target,route=>route.fulfill({status:200,contentType:"text/event-stream",body:
      "event: agent-event\ndata: "+JSON.stringify({type:"error",error:"测试连接中断",conversation_id:customId})+"\n\n"}),{times:1});
    await field.press("Enter");
    await card.getByRole("alert").waitFor();
    assert.equal(await field.inputValue(),"给学校社团看");
    assert.equal((await pending(customId)).question_id,before.question_id);
    assert.equal(await page.locator(".reply-receipt").count(),0);
    await shoot("retained");
    await button("回答并继续").click();
    await card.getByText(second.title,{exact:true}).waitFor();
    assert.deepEqual(answers.at(-1),{option_id:null,text:"给学校社团看"});
    await shoot("narrow");
    await button("停止本轮").click();await card.waitFor({state:"hidden"});
    checks.push("自定义回答、模拟连接失败保留输入、重新提交、窄屏深色");
    await page.setViewportSize({width:1386,height:790});
    await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
    const root=await start("主对话补充");
    const mainQuestion=await pending(root);
    await go(root);await card.waitFor();
    await field.fill("原问题的草稿");
    await button("另开任务").click();
    await composer.fill("另一个问题");await composer.press("Enter");
    const back=page.getByRole("button",{name:"回到主对话"});
    await back.waitFor();await card.waitFor();
    assert.equal(await field.inputValue(),"");
    const [lane]=await json("GET","conversations/"+root+"/lanes");
    assert.notEqual((await pending(lane.id)).question_id,mainQuestion.question_id);
    await field.fill("并行任务的回复");await field.press("Enter");
    await card.getByText(second.title,{exact:true}).waitFor();
    assert.deepEqual(answers.at(-1),{option_id:null,text:"并行任务的回复"});
    assert.equal((await pending(root)).question_id,mainQuestion.question_id);
    const activeRow=page.locator('.history-row-primary[aria-current="true"]');
    await activeRow.filter({hasText:"另一个问题"}).waitFor();
    await page.locator('.history-row-primary[title="主对话补充"]').click();
    await activeRow.filter({hasText:"主对话补充"}).waitFor();
    assert.equal(await field.inputValue(),"原问题的草稿");
    await page.getByRole("button",{name:"并行运行",exact:true}).click();
    await page.getByRole("dialog").getByRole("button",{name:/另一个问题/}).click();
    await card.getByText(second.title,{exact:true}).waitFor();
    await shoot("parallel");
    await button("停止本轮").click();await card.waitFor({state:"hidden"});
    await back.click();await card.waitFor();
    assert.equal(await field.inputValue(),"原问题的草稿");
    await button("停止本轮").click();await card.waitFor({state:"hidden"});
    checks.push("主对话和并行任务分别接收回复，停止并行任务后主对话仍保留原问题和草稿");
    await json("POST","security/grants",{permission_id:"filesystem.write",effect:"allow",resource:{type:"filesystem",root:workspace,recursive:true}});
    await json("PUT","security/approval-mode",{mode:"full_approval"});
    const {id:approvalId}=await json("POST","conversations",{title:approvalPrompt});
    const stream=await (await api("POST","chat",{conversation_id:approvalId,message:approvalPrompt,workspace_mode:"work"})).text();
    assert.match(stream,/approval_required/);
    await go(approvalId);
    await page.getByRole("button",{name:"查看待确认",exact:true}).waitFor();
    assert.equal(await card.count(),0);
    await page.locator(".conversation-message-user > p").first().evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    const actions=page.getByRole("group",{name:"选中文字操作"});
    await actions.waitFor();
    assert.equal(await actions.getByRole("button").count(),1);
    assert.equal(await actions.getByRole("button").innerText(),"复制");
    await page.keyboard.press("Escape");
    requests.length=0;
    await composer.fill("可以");await composer.press("Enter");
    await page.locator("#chat-execution-panel").waitFor();
    assert.equal(await composer.inputValue(),"可以");
    assert.equal((await json("GET","conversations/"+approvalId)).run_status,"waiting_approval");
    assert.ok(!requests.some(path=>path.endsWith("/lanes")||path.endsWith("/answer")||path.includes("/approvals/")));
    assert.equal(existsSync(approvalFile),false);
    checks.push("待审批时输入「可以」会保留原文并打开审批面板，未触发操作或创建并行任务");
    return {status:"passed",checks};
  } finally {provider.closeAllConnections();provider.close();}
}
