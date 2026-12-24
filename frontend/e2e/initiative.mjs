import assert from "node:assert/strict";
import { join } from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";

export async function runInitiative(params) {
  const observed=[];
  const scenario=process.argv.includes("--chat-agenda") ? await import("./chat-agenda.mjs") : process.argv.includes("--experience") ? await import("./experience.mjs") : null;
  const provider=createServer(async(req,res)=>{
    const chunks=[]; for await(const chunk of req) chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));
    observed.push(payload.messages);
    if(scenario) return scenario.respond(payload,res);
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const delta={content:"我听到了，你想先讲清楚项目解决了什么问题。"};
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  provider.listen(0,"127.0.0.1");await once(provider,"listening");
  try { return await runScenario(params,provider.address().port,observed); }
  finally {provider.closeAllConnections();provider.close();}
}

async function runScenario({ page, frontendPort, backendPort, controlToken, evidenceDir },port,observed) {
  const checks = [];
  const api = async (path, body) => {
    const request = await fetch("http://127.0.0.1:"+backendPort+"/api/"+path,{
      method:body?"POST":"GET",headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},
      body:body?JSON.stringify(body):undefined,
    });
    if(!request.ok)throw new Error(path+" "+request.status+" "+await request.text());
    if (request.headers.get("content-type")?.includes("text/event-stream"))return request.text();
    return request.json();
  };
  const home = async () => {
    await page.goto("http://127.0.0.1:"+frontendPort+"/chat",{waitUntil:"domcontentloaded"});
    await page.getByRole("textbox",{name:"聊天输入",exact:true}).waitFor();
  };
  const card = page.getByRole("region",{name:"小涟想和你聊聊"});
  const btn = name => page.getByRole("button",{name,exact:true});
  const snap = (name,view=page) => view.screenshot({path:join(evidenceDir,name+".png"),animations:"disabled"});
  const traffic=[];
  page.on("request",r=>{if(r.method()==="POST")traffic.push(new URL(r.url()).pathname);});
  page.setDefaultTimeout(14000);
  page.setDefaultNavigationTimeout(45000);
  await page.setViewportSize({width:1386,height:790});
  await page.addInitScript(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
  const settings=await api("settings");
  const put=await fetch("http://127.0.0.1:"+backendPort+"/api/settings",{
    method:"PUT",headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},
    body:JSON.stringify({...settings,model:{...settings.model,provider:"openai",name:"initiative-fixture",base_url:"http://127.0.0.1:"+port,api_key_env:"YILIAN_QUESTION_FIXTURE_KEY",api_key_ref:null}})
  });
  assert(put.ok);
  const day=await api("proactive/day");
  await api("proactive/day",{action:"settings",revision:day.revision,preferences:{...day.preferences,greeting:false,name:"小林"}});
  if(process.argv.includes("--chat-agenda")){
    const {verifyPlan}=await import("./chat-agenda.mjs");
    return verifyPlan({page,api,btn,snap,checks,traffic,home,frontendPort,observed});
  }
  if(process.argv.includes("--experience")){
    const {verifyExperience}=await import("./experience.mjs");
    return verifyExperience({page,api,btn,snap,checks,traffic,home,frontendPort,observed});
  }
  const initial=await api("proactive");
  assert(!initial.settings.enabled);
  await home();
  await btn("让小涟主动找我聊聊").click();
  const panel=page.getByRole("dialog",{name:"主动设置"});
  await panel.waitFor();
  await panel.getByRole("button",{name:"取消"}).click();
  assert(!(await api("proactive")).settings.enabled);
  await btn("让小涟主动找我聊聊").click();
  await panel.getByRole("button",{name:"保存设置"}).click();
  await panel.waitFor({state:"hidden"});
  const prefs = (await api("proactive")).settings;
  assert(prefs.enabled && prefs.dialogue && prefs.tone==="companion" && !prefs.model_review);
  checks.push("从新对话页主动开启，取消不改变原设置，未开启外部模型复盘");
  await api("proactive",{action:"configure",settings:{...prefs,quiet_start:0,quiet_end:0,idle_review:false}});
  if (process.argv.includes("--goal")) {
    const title="准备下周的项目答辩";
    const created=await api("proactive",{action:"create",title});
    const goal=created.goals.find(g=>g.title===title);
    await home();
    await card.getByText(title).waitFor();
    await card.getByText(/试着讲一遍开场/).waitFor();
    await snap("presentation-card",card);
    await snap("presentation-home");
    const draft=page.getByRole("textbox",{name:"聊天输入",exact:true});
    await draft.fill("下次回到这里继续写");
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    await page.waitForFunction(()=>document.documentElement.dataset.colorScheme==="dark");
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await snap("presentation-narrow");
    if (process.argv.includes("--later")) {
      await card.getByRole("button",{name:"一小时后"}).click();
      await card.waitFor({state:"hidden"});
      assert.equal(await draft.inputValue(),"下次回到这里继续写");
      const deferred=await api("proactive",{action:"check_in"});
      assert(!deferred.invitation);
      assert(deferred.goals.find(g=>g.id===goal.id).later_until>=Date.now()+3_590_000);
      assert.equal((await api("conversations")).length,0);
      checks.push("推迟一小时：数据库记录和返回值正确，未新建会话，草稿保留");
    } else {
      await card.getByRole("button",{name:"聊一聊"}).click();
      await page.waitForURL(/chat\/proactive-/);
      await page.locator(".conversation-message-assistant").getByText(/试着讲一遍开场/).waitFor();
      const thread=await api("conversations/"+page.url().split("/").pop());
      assert.deepEqual(thread.messages.map(m=>m.role),["assistant"]);
      assert(thread.messages[0].content.includes(title));
      assert((await api("proactive")).goals.find(g=>g.id===goal.id).joined);
      await snap("follow-up-chat");
      assert.equal(observed.length,0);
      assert(!traffic.some(path=>path==="/api/chat" || path.includes("/approvals/")));
      const reply="我想先从项目解决了什么问题讲起。";
      await draft.fill(reply);
      await draft.press("Enter");
      await page.getByText("我听到了，你想先讲清楚项目解决了什么问题。",{exact:true}).first().waitFor();
      const messages=observed.find(list=>list?.some(row=>row.role==="user"&&row.content===reply));
      assert(messages?.some(row=>row.role==="assistant" && row.content?.includes(title) && row.content.includes("试着讲一遍开场")));
      assert.equal(messages.filter(row=>row.role==="user"&&row.content===reply).length,1);
      checks.push("本地模拟模型收到原开场和唯一一条用户回复，接续同一对话");
      await page.goBack({waitUntil:"domcontentloaded"});
      await draft.waitFor();
      assert.equal(await draft.inputValue(),"下次回到这里继续写");
      checks.push("实际委托进入跟进对话，保留主题和问题、原草稿，没有代发");
    }
    assert.equal(traffic.filter(path=>path==="/api/chat").length,process.argv.includes("--later")?0:1);
    assert(!traffic.some(path=>path.includes("/approvals/")));
    return {status:"passed",checks};
  }
  const snapshot=await api("proactive",{action:"check_in"});
  assert.ok(snapshot.invitation,"missing opening during "+snapshot.activity);
  await home();
  await card.getByText(/小林/).first().waitFor();
  await snap("daily",card);
  assert.equal((await api("conversations")).length,0);
  await card.getByRole("button",{name:"聊一聊"}).click();
  await page.waitForURL(/chat\/proactive-/);
  await page.locator(".conversation-message-assistant").waitFor();
  const chatId=page.url().split("/").pop();
  const history=await api("conversations/"+chatId);
  assert.deepEqual(history.messages.map(m=>m.role),["assistant"]);
  assert.ok(history.messages[0].content.includes(snapshot.invitation.question));
  assert.equal((await api("proactive",{action:"check_in"})).invitation,undefined);
  checks.push("带称呼的日常话题，点击后仅一条助手消息，未触发用户发言或重复提起");

  assert(!traffic.some(path=>path==="/api/chat" || path.includes("/approvals/")));
  return {status:"passed",checks};
}
