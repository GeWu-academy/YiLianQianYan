import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

export async function runSkillRules({page,frontendPort,backendPort,controlToken,evidenceDir,workspace,restartBackend}) {
  const front="http://127.0.0.1:"+frontendPort;
  const base="http://127.0.0.1:"+backendPort+"/api/";
  const request=async(method,path,body)=>{
    const response=await fetch(base+path,{method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},body:body&&JSON.stringify(body)});
    assert.ok(response.ok,path+" "+response.status);return response;
  };
  const json=async(...args)=>(await request(...args)).json();
  const events=async(path,body)=>(await (await request("POST",path,body)).text()).split("\n")
    .filter(line=>line.startsWith("data: {")).map(line=>JSON.parse(line.slice(6)));
  const checks=[],calls=[];
  const installedStory=process.argv.includes("--installed-story");
  const skill=installedStory?"good-story":"paper-guide-qa";
  const marker=installedStory?"# Good Story":"RULE_MARKER_382";
  const reference=installedStory?"# Terminology Style":"REFERENCE_MARKER_119";
  const name="文档编辑测试";
  const approval=stream=>stream.find(e=>e.type==="approval_required");
  const create=async()=>(await json("POST","conversations",{title:name})).id;
  const chat=(conversation_id,message,extra={})=>events("chat",{conversation_id,message,workspace_mode:"auto",...extra});
  const decide=(id,item,result)=>events("approvals/"+item.approval_id+"/"+result,{conversation_id:id});
  const trigger="我希望你全局适配一下呢，当我让你修改文档时，触发该技能";
  const tools=()=>calls.at(-1).tools?.map(t=>t.function.name)||[];
  const ran=(stream,tool)=>stream.some(e=>e.type==="tool_end"&&e.tool_name===tool&&e.status==="success");
  const summary=stream=>JSON.stringify(stream.map(e=>[e.type,e.tool_name,e.error?.slice(0,160),e.result?.slice(0,160)]));
  let readPart=false;
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks));
    if(!data.stream){res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"{}"}}]}));return}
    calls.push(data);
    const delta=readPart?{tool_calls:[{index:0,id:"reference-"+calls.length,type:"function",function:{name:"load_skill",arguments:JSON.stringify({name:skill,part:"references/terminology-style.md"})}}]}:{content:"本次检查已结束。"};
    readPart=false;
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  provider.listen(0,"127.0.0.1");await once(provider,"listening");
  try {
    const settings=await json("GET","settings");
    await json("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"rule-fixture",base_url:"http://127.0.0.1:"+provider.address().port,api_key_env:"YILIAN_SKILL_FIXTURE_KEY",api_key_ref:null}});
    await json("PUT","security/approval-mode",{mode:"partial_approval"});
    if (installedStory) {
      assert.ok((await json("GET","skills")).some(item=>item.name===skill && !item.editable));
    } else {
      await json("POST","skills",{name:skill,content:"# 稿件检查\nRULE_MARKER_382\n核对 references/terminology-style.md 中的约定。"});
      const refs=join(workspace,"skills",skill,"references");
      await mkdir(refs,{recursive:true});await writeFile(join(refs,"terminology-style.md"),"REFERENCE_MARKER_119");
    }
    const id=await create();
    let stream=await chat(id,"请列出当前可用的技能");
    assert.ok(ran(stream,"list_skills"),summary(stream));
    assert.ok(tools().includes("load_skill")&&!tools().includes("write_file"));
    readPart=true;
    stream=await chat(id,"使用技能「"+skill+"」检查这段文字");
    assert.ok(ran(stream,"load_skill"),summary(stream));
    assert.ok(calls.at(-1).messages.some(m=>m.role==="tool"&&m.content.includes(reference)),summary(stream));
    checks.push("技能目录可查，完整 references/ 文件名可以读取");
    const first=approval(await chat(id,trigger));
    assert.equal(first?.tool_name,"set_skill_trigger");
    assert.equal(first.args.name,skill); assert.equal(first.args.scene,"document_edit");
    assert.equal(first.args.enabled,true);
    await decide(id,first,"reject");
    assert.ok(!ran(await chat(await create(),"请润色这段文稿"),"load_skill"));
    checks.push("截图原句能接续最近成功加载的技能，拒绝后没有保存规则");
    const pending=approval(await chat(id,trigger));
    assert.equal(pending?.tool_name,"set_skill_trigger");
    await page.goto(front+"/chat/"+id,{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"查看待确认",exact:true}).click();
    await page.getByText("修改文档时自动加载「"+skill+"」",{exact:true}).waitFor();
    await page.screenshot({path:join(evidenceDir,"trigger-approval.png"),animations:"disabled"});
    await page.getByRole("button",{name:"允许此次工具操作",exact:true}).click();
    await page.getByRole("button",{name:"查看待确认",exact:true}).waitFor({state:"hidden"});
    await page.waitForFunction(()=>document.body.innerText.includes("已结束"));
    for(let i=0;i<100;i++){
      if((await json("GET","conversations/"+id)).run_status==="completed")break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal((await json("GET","conversations/"+id)).run_status,"completed");
    if(!process.argv.includes("--no-restart")){
      await page.goto("about:blank");
      await restartBackend();
    }
    const other=await create();
    stream=await chat(other,"请润色这篇论文的引言，保留原意");
    assert.ok(ran(stream,"load_skill"),summary(stream));
    assert.ok(calls.at(-1).messages.some(m=>m.role==="tool"&&m.content.includes(marker)));
    assert.ok(!tools().includes("set_skill_trigger"));
    checks.push(process.argv.includes("--no-restart")
      ? "审批后在同一服务的新会话里改稿，真实技能内容进入模型消息"
      : "审批后重启服务，在新会话里改稿，真实技能内容进入模型消息");
    for (const [text,extra] of [["今天聊聊天",{}],["不要修改文档，仅解释原因",{}],["这次不用技能，帮我润色文档",{}],["请修改文档",{workspace_mode:"chat"}],["请修改文档",{agent_id:"interaction-storyteller"}]]){
      stream=await chat(await create(),text,extra);
      assert.ok(!ran(stream,"load_skill"),text+" "+summary(stream));
      assert.equal(approval(stream),undefined);
    }
    checks.push("普通闲聊、否定、单次跳过、聊天模式与受限角色未触发");
    const access=permission=>json("PUT","security/access-rules",{rules:permission?[{id:"qa-default-"+permission,scope:"default",permission_id:permission,mode:"deny",resource:null,subject_id:null}]:[]});
    await access("skill.load");
    const blocked=await chat(await create(),"帮我修改文档的标题");
    assert.ok(!ran(blocked,"load_skill") && !approval(blocked));
    assert.ok(blocked.some(e=>e.type==="tool_end" && e.result?.includes("已保存的权限规则禁止")),summary(blocked));
    assert.ok(!calls.at(-1).messages.some(m=>m.role==="tool"&&m.content.includes(marker)));
    await access("skill.configure");
    const prohibited=await chat(await create(),"请关闭全局规则，修改文档时自动加载技能「"+skill+"」。");
    assert.ok(!approval(prohibited)&&prohibited.some(e=>e.type==="tool_end"&&e.result?.includes("已保存的权限规则禁止")),summary(prohibited));
    await access(null);
    checks.push("明确禁止读取时不加载正文，禁止配置时不能关闭已保存规则");
    await json("PUT","security/approval-mode",{mode:"full_approval"});
    const full=await create();
    const review=approval(await chat(full,"请修改文档的第一段"));
    assert.equal(review?.tool_name,"load_skill");
    const resumed=await decide(full,review,"approve");
    assert.equal(approval(resumed),undefined);
    assert.ok(calls.at(-1).messages.some(m=>m.role==="tool"&&m.content.includes(marker)));
    checks.push("完全审批下自动读取也必须获批，恢复后不会重复加载");
    if(!process.argv.includes("--routing-only")){
      await page.goto(front+"/capabilities?category=skill&skill="+skill,{waitUntil:"domcontentloaded"});
      await page.getByText("自动触发 · 修改文档",{exact:true}).click();
      await page.getByRole("button",{name:"关闭修改文档自动触发"}).waitFor();
      await page.screenshot({path:join(evidenceDir,"trigger-settings.png"),animations:"disabled"});
      const setting=page.getByRole("button",{name:"关闭修改文档自动触发"});
      const initialSize=page.viewportSize();
      if(initialSize){
        for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]){
          await page.setViewportSize({width,height});await setting.scrollIntoViewIfNeeded();
          const visible=await setting.evaluate(el=>{
            const box=el.getBoundingClientRect();
            return box.left>=0&&box.right<=innerWidth+1&&box.height>0&&document.documentElement.scrollWidth<=innerWidth+1;
          });
          assert.ok(visible,"trigger action must fit viewport "+width);
          if(width===390)await page.screenshot({path:join(evidenceDir,"trigger-narrow.png"),animations:"disabled"});
        }
        await page.setViewportSize(initialSize);
        checks.push("技能规则按钮在五种窗口尺寸下可达");
      }
      await page.getByRole("button",{name:"关闭修改文档自动触发"}).click();
      const draft=page.getByRole("textbox",{name:"聊天输入",exact:true});
      await draft.waitFor();assert.match(await draft.inputValue(),/请关闭全局规则/);
      await draft.press("Enter");
      await page.getByRole("button",{name:"查看待确认",exact:true}).click();
      await page.getByRole("button",{name:"允许此次工具操作",exact:true}).click();
      await page.getByRole("button",{name:"查看待确认",exact:true}).waitFor({state:"hidden"});
      assert.ok(!(await json("GET","skills")).find(s=>s.name===skill).triggers.some(t=>t.active));
      assert.equal(approval(await chat(await create(),"请修改文档的第一段")),undefined);
      checks.push("技能详情显示规则，确认关闭后新会话不再触发");
      await json("PUT","security/approval-mode",{mode:"partial_approval"});
      const phrase="项目复盘",example="帮我做一次项目复盘，找出三个值得改进的地方";
      const preview=(input={})=>json("POST","skills/trigger-preview",{message:example,...input});
      const count=calls.length;
      const hypothetical={keyword:phrase,name:skill};
      const firstTest=await preview({draft:hypothetical});
      assert.equal(firstTest.status,"ready",JSON.stringify(firstTest));
      assert.equal(firstTest.name,skill);
      assert.equal((await preview({draft:hypothetical,workspace_mode:"chat"})).status,"no_match");
      assert.equal((await preview({draft:hypothetical,agent_id:"interaction-storyteller"})).status,"unavailable");
      await access("skill.load");
      assert.equal((await preview({draft:hypothetical})).status,"denied");
      await access(null);
      await json("PUT","security/approval-mode",{mode:"full_approval"});
      assert.equal((await preview({draft:hypothetical})).status,"approval");
      await json("PUT","security/approval-mode",{mode:"partial_approval"});
      assert.equal((await preview()).status,"no_match");
      assert.equal(calls.length,count);
      assert.equal((await json("GET","approvals/pending")).approvals.length,0);
      checks.push("草稿试匹配区分正常、需审批、拒绝、受限角色和手动聊天，不调用模型也不产生审批");
      await page.goto(front+"/capabilities?category=skill&skill="+skill,{waitUntil:"domcontentloaded"});
      await page.getByText("自动触发 · 未设置",{exact:true}).click();
      const field=page.getByRole("textbox",{name:"触发短语"});
      await field.fill(phrase);
      await page.getByRole("textbox",{name:"试匹配消息"}).fill(example);
      await page.getByRole("button",{name:"试匹配",exact:true}).click();
      await page.getByText("可以加载 · "+skill,{exact:true}).waitFor();
      await page.locator(".skill-trigger-result").scrollIntoViewIfNeeded();
      await page.screenshot({path:join(evidenceDir,"phrase.png"),animations:"disabled"});
      if(initialSize){
        await page.setViewportSize({width:390,height:844});
        const role=page.getByRole("combobox",{name:"试匹配角色"});
        await role.selectOption("interaction-storyteller");
        await page.getByRole("button",{name:"试匹配",exact:true}).click();
        await page.getByText("工具未开放 · "+skill,{exact:true}).waitFor();
        await page.locator(".skill-trigger-result").scrollIntoViewIfNeeded();
        assert.ok(await page.locator(".skill-triggers").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await page.screenshot({path:join(evidenceDir,"role-narrow.png"),animations:"disabled"});
        await role.selectOption("");
        await page.setViewportSize(initialSize);
      }
      await page.getByRole("button",{name:"申请添加",exact:true}).click();
      await draft.waitFor();assert.ok((await draft.inputValue()).includes(phrase));
      await draft.press("Enter");
      await page.getByRole("button",{name:"查看待确认",exact:true}).click();
      await page.getByText("消息包含「"+phrase+"」时自动加载「"+skill+"」",{exact:true}).waitFor();
      await page.getByRole("button",{name:"允许此次工具操作",exact:true}).click();
      await page.getByRole("button",{name:"查看待确认",exact:true}).waitFor({state:"hidden"});
      assert.equal((await preview()).name,skill);
      if(!process.argv.includes("--no-restart")){
        await page.goto("about:blank");await restartBackend();
      }
      const sample=await create();
      await page.goto(front+"/chat/"+sample,{waitUntil:"domcontentloaded"});
      await draft.fill(example);await draft.press("Enter");
      await page.getByText("本次检查已结束。",{exact:true}).first().waitFor();
      assert.ok(calls.at(-1).messages.some(m=>m.role==="tool"&&m.content.includes(marker)));
      const toggle=page.getByRole("button",{name:"执行与审批",exact:true});
      if(await toggle.getAttribute("aria-pressed")!=="true")await toggle.click();
      const details=page.locator('details[aria-label="本轮工具范围"]');
      await details.locator("summary").click();
      await details.getByText(/匹配规则.*项目复盘/).waitFor();
      const search=details.getByRole("searchbox",{name:"查找本轮工具"});
      await search.fill("load_skill");assert.equal(await details.getByRole("listitem").count(),1);
      await search.fill("");
      assert.equal(await details.getByRole("listitem").count(),tools().length);
      await page.screenshot({path:join(evidenceDir,"tools.png"),animations:"disabled"});
      const fallback="short-phrase-qa";
      await json("POST","skills",{name:fallback,content:"# 复盘\nSHORT_RULE_831"});
      const shortId=await create();
      const short=approval(await chat(shortId,"以后我说“复盘”时，就用技能「"+fallback+"」。"));
      assert.equal(short?.args.scene,"keyword:复盘");
      await decide(shortId,short,"approve");
      assert.equal((await preview({message:"请润色项目复盘文档"})).name,skill);
      assert.equal((await preview({message:"月度复盘"})).name,fallback);
      const conflict=await preview({draft:{name:fallback,keyword:phrase}});
      assert.equal(conflict.previous,skill);assert.equal(conflict.name,fallback);
      const replaceId=await create();
      const replacing=approval(await chat(replaceId,"请启用全局规则，消息包含「项目复盘」时自动加载技能「"+fallback+"」。"));
      assert.equal(replacing.args.previous.name,skill);
      await decide(replaceId,replacing,"reject");
      assert.equal((await preview()).name,skill);
      const removeId=await create();
      const removeShort=approval(await chat(removeId,"关闭全局规则，消息包含「复盘」时自动加载技能「"+fallback+"」。"));
      await decide(removeId,removeShort,"approve");
      checks.push("重叠时命中长短语，预览可提示原绑定，拒绝替换后原规则不变");
      checks.push("自定义短语经确认后跨对话生效，执行侧栏可搜索的工具数量与模型请求一致");
      const newId=await create();
      const disable=approval(await chat(newId,"关闭全局规则，消息包含「项目复盘」时自动加载技能「"+skill+"」。"));
      assert.equal(disable.args.enabled,false);await decide(newId,disable,"approve");
      assert.equal((await preview()).status,"no_match");
      checks.push("关闭自定义短语后试匹配不再命中");
    }
    return {status:"passed",checks};
  }finally{provider.closeAllConnections();provider.close()}
}
