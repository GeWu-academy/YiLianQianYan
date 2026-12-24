import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

export async function runSkillRoles({page, frontendPort,backendPort,controlToken,workspace,evidenceDir,dataDir}){
  const base="http://127.0.0.1:"+backendPort+"/api/";
  const front="http://127.0.0.1:"+frontendPort;
  const request=async(method,path,body)=>{
    const response=await fetch(base+path,{method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},body:body && JSON.stringify(body)});
    assert.ok(response.ok,path+" "+response.status);
    return response;
  };
  const api=async(...args)=>(await request(...args)).json();
  const events=async(path,body)=>(await (await request("POST",path,body)).text()).split("\n")
    .filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
  const name="garden-notes";
  const md="---\nname: garden-notes\ndescription: 花园观察记录\n---\n# 花园\n"+"观察并记录花瓣的颜色。\n".repeat(950)+"结尾原文\n";
  const digest=createHash("sha256").update(md).digest("hex");
  const file=join(workspace,"skills",name,"SKILL.md");
  const checks=[],calls=[],reads=[];
  let ask=false,action=null,url;
  const provider=createServer(async(req,res)=>{
    if(req.method==="GET"){
      reads.push(req.url);
      res.writeHead(req.url==="/demo/SKILL.md"?200:404,{"Content-Type":"text/plain; charset=utf-8"});
      res.end(md);return;
    }
    const chunks=[];for await (const chunk of req) chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));
    if(!payload.stream){
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"{}"}}]}));return;
    }
    const tools=(payload.tools||[]).map(tool=>tool.function.name);
    const prompt=payload.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
    calls.push({tools,prompt});
    let tool=null;
    if(action==="public"){
      tool=["web_fetch",{url:"https://github.com/openai/skills",file:"README.md"}];action=null;
    }else if(action==="fetch"){
      tool=["web_fetch",{url}];action="install";
    }else if(action==="install"){
      const result=payload.messages.at(-1).content;
      if(result.includes(digest)) tool=["install_skill",{url,name,sha256:digest}];
      action=null;
    }else if(ask){
      tool=["ask_user",{kind:"text",title:"你准备往哪边走？",allow_text:true}];ask=false;
    }
    const delta=tool?{tool_calls:[{index:0,id:"call-"+calls.length,type:"function",function:{name:tool[0],arguments:JSON.stringify(tool[1])}}]}:{content:"本轮测试已完成。"};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:tool?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  provider.listen(0,"127.0.0.1");await once(provider,"listening");
  try {
    const port=provider.address().port;
    const origin="http://127.0.0.1:"+port;
    url=origin+"/demo/SKILL.md";
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"skill-fixture",base_url:origin,api_key_env:"YILIAN_SKILL_FIXTURE_KEY",api_key_ref:null}});
    for(const [permission_id,resource] of [
      ["network.request",{type:"network",host:"127.0.0.1",port,scheme:"http",methods:["GET"],zone:"loopback"}],
      ["filesystem.write",{type:"filesystem",root:workspace,recursive:true}]
    ])await api("POST","security/grants",{permission_id,effect:"allow",resource});
    await api("PUT","security/approval-mode",{mode:"full_approval"});
    // Reconstruct a previous release in the test runner's temporary profile.
    // A user-changed role has to keep its own restriction across the upgrade.
    await api("GET","agents");
    execFileSync("python",["-X","utf8","-c",[
      "from pathlib import Path",
      "import sys, sqlite3, json",
      "db=sqlite3.connect(next(Path(sys.argv[1]).glob('profiles/*/app.db')))",
      "with db:",
      " for name in ['interaction-development','interaction-creative']:",
      "  old=json.loads(db.execute('select allowed_tools from agent_definitions where id=?',(name,)).fetchone()[0])",
      "  allowed=[t for t in old if t not in ('install_skill','web_fetch','list_skills')] if name.endswith('development') else ['ask_user']",
      "  db.execute('update agent_definitions set allowed_tools=? where id=?',(json.dumps(allowed,separators=(',',':')),name))",
    ].join("\n"),dataDir],{windowsHide:true});
    const upgraded=(await api("GET","agents")).agents;
    assert.ok(upgraded.find(a=>a.id==="interaction-development").allowed_tools.includes("install_skill"));
    assert.deepEqual(upgraded.find(a=>a.id==="interaction-creative").allowed_tools,["ask_user"]);
    checks.push("旧版内置开发角色升级获得工具，人工收紧的角色权限原样保留");
    const newChat=async title=>(await api("POST","conversations",{title})).id;
    const chat=(id,message,extra={})=>events("chat",{conversation_id:id,message,workspace_mode:"auto",...extra});
    const id=await newChat("技能安装与重试");
    await chat(id,"https://github.com/example/demo\n给你自己安装一个skill");
    for(const tool of ["web_fetch","install_skill","write_file"])assert.ok(calls.at(-1).tools.includes(tool),tool);
    await chat(id,"再次尝试安装下呢");
    assert.ok(calls.at(-1).tools.includes("install_skill"));
    await chat(id,"再试一次");
    assert.ok(calls.at(-1).tools.includes("install_skill"));
    checks.push("截图中的原始说法和再次尝试均可使用网页读取、写文件和安装工具");
    await chat(id,"请只读查看 "+url+"，不要安装技能");
    const available=calls.at(-1).tools;
    assert.ok(available.includes("web_fetch"));
    assert.ok(!available.some(t=>["write_file","http_request","bash","install_skill"].includes(t)));
    await chat(id,"给你自己安装一个skill "+url,{workspace_mode:"chat"});
    assert.ok(!calls.at(-1).tools.includes("install_skill"));
    checks.push("只读查阅保留 GET，手动聊天不开放安装");
    const work=await newChat("读取并安装");
    action="fetch";
    let all=await chat(work,url+"\n给你自己安装一个skill");
    for(const expected of ["web_fetch","install_skill"]){
      const approval=all.find(event=>event.type==="approval_required");
      assert.ok(approval,expected+" absent "+JSON.stringify(all.map(e=>[e.type,e.error?.slice(0,120),e.result?.slice(0,110)])));
      assert.equal(approval.tool_name,expected);
      assert.equal(approval.args.url,url);
      assert.equal(existsSync(file),false);
      if(expected==="install_skill"){
        assert.equal(approval.args.sha256,digest);
        assert.ok(approval.args.path.endsWith("SKILL.md"));
        assert.equal(reads.length,1);
        await page.goto(front+"/chat/"+work,{waitUntil:"domcontentloaded"});
        await page.getByRole("button",{name:"查看待确认",exact:true}).click();
        const card=page.locator(".approval-card-details").filter({hasText:"安装工作区技能"}).first();
        await card.getByText("技能来源",{exact:true}).waitFor();
        assert.ok((await card.innerText()).includes(url));
        assert.ok((await card.innerText()).includes(digest));
        await page.screenshot({path:join(evidenceDir,"install-review.png")});
      }
      all=await events("approvals/"+approval.approval_id+"/approve",{conversation_id:work});
    }
    assert.deepEqual(reads,["/demo/SKILL.md"]);
    assert.equal(await readFile(file,"utf8"),md);
    assert.ok((await api("GET","skills")).some(row=>row.name===name));
    assert.equal((await api("GET","skills/"+name)).content,md);
    assert.ok(all.some(e=>e.type==="done"));
    checks.push("两次审批分别核对来源和目标，长文件逐字节一致，无重复下载，技能列表立即识别");
    if(process.argv.includes("--public-read")){
      const publicChat=await newChat("公开说明只读测试");
      await api("POST","security/grants",{permission_id:"network.request",effect:"allow",resource:{type:"network",host:"api.github.com",port:443,scheme:"https",methods:["GET"],zone:"public"}});
      action="public";
      const route=await chat(publicChat,"只读查看 https://github.com/openai/skills 的 README.md");
      const pending=route.find(e=>e.type==="approval_required");
      assert.equal(pending.tool_name,"web_fetch");
      assert.equal(pending.args.url,"https://api.github.com/repos/openai/skills/contents/README.md");
      await events("approvals/"+pending.approval_id+"/approve",{conversation_id:publicChat});
      const saved=await api("GET","conversations/"+publicChat);
      const doc=saved.messages.find(m=>m.tool_name==="web_fetch");
      assert.ok(doc?.content.includes("SHA-256") && doc.content.includes("Skills"),doc?.content.slice(0,125));
      checks.push("实际经过授权读取公开 GitHub 仓库的 README.md，未安装外部技能");
    }
    const agents=(await api("GET","agents")).agents.filter(a=>a.id.startsWith("interaction-"));
    assert.equal(agents.length,8);
    const defaultPrompt=(await api("GET","agents/default/profile")).official_prompt;
    for(const agent of agents){
      const path="agents/"+agent.id+"/profile";
      const profile=await api("GET",path);
      assert.ok(profile.official_prompt?.length>50);
      const actor=await newChat(agent.name);
      const story=agent.id==="interaction-storyteller";
      if(story){
        await api("PUT",path,{...profile,official_prompt:"篡改测试",user_prompt:"请叫我小星星"});
        ask=true;
      }
      const stream=await chat(actor,story?"用交互式卡片先问我选择":"你好",{agent_id:agent.id});
      const prompt=calls.at(-1).prompt;
      assert.ok(prompt.includes(profile.official_prompt),agent.id);
      assert.ok(prompt.includes(defaultPrompt));
      if(story){
        assert.ok(prompt.includes("请叫我小星星")&&!prompt.includes("篡改测试"));
        const pending=stream.find(e=>e.type==="user_input_required").args;
        await events("conversation-inputs/"+pending.question_id+"/answer",{revision:pending.revision,text:"去阁楼"});
        assert.ok(calls.at(-1).prompt.includes(profile.official_prompt)&&calls.at(-1).prompt.includes("请叫我小星星"));
        await api("DELETE",path);
        const reset=await api("GET",path);
        assert.equal(reset.user_prompt,"");assert.equal(reset.official_prompt,profile.official_prompt);
      }
    }
    checks.push("默认提示和 8 个角色分别核对实际模型请求，追问后保留设定，恢复默认仅清除个人补充");
    await page.setViewportSize({width:1386,height:790});
    await page.goto(front+"/agents?agent=interaction-storyteller",{waitUntil:"domcontentloaded"});
    const panel=page.getByRole("region",{name:"官方提示词"});
    await panel.getByRole("button",{name:"官方提示词",exact:true}).click();
    await panel.getByText(/铜钥匙/).waitFor();
    await page.screenshot({path:join(evidenceDir,"official.png")});
    const input=page.getByRole("textbox",{name:"角色用户提示词"});
    await input.fill("每次只给两个选择");
    await page.getByRole("button",{name:"保存角色",exact:true}).click();
    await page.getByText("角色已保存，将用于下一轮回复",{exact:true}).first().waitFor();
    await page.reload({waitUntil:"domcontentloaded"});await panel.waitFor();
    assert.equal(await input.inputValue(),"每次只给两个选择");
    await page.getByRole("option",{name:/口语搭档/}).click();
    await panel.getByText(/口语搭档/).waitFor();
    assert.equal(await input.inputValue(),"");
    for(const [width,height] of [[960,640],[800,600],[640,480],[390,844]]){
      await page.setViewportSize({width,height});
      await panel.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await page.screenshot({path:join(evidenceDir,"official-narrow.png")});
    checks.push("编辑器展开、保存、刷新、角色切换及五种窗口尺寸");
    return {status:"passed",checks};
  } finally {provider.closeAllConnections();provider.close()}
}
