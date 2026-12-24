import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

export async function runSkillPackages({page,frontendPort,backendPort,controlToken,evidenceDir,workspace}) {
  const api=async(method,path,body)=>{
    const response=await fetch("http://127.0.0.1:"+backendPort+"/api/"+path,{method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":controlToken},body:body&&JSON.stringify(body)});
    assert.ok(response.ok,path+" "+response.status);return response;
  };
  const json=async(...args)=>(await api(...args)).json();
  const events=async(path,body)=>(await (await api("POST",path,body)).text()).split("\n").filter(s=>s.startsWith("data: {")).map(s=>JSON.parse(s.slice(6)));
  execFileSync("python",["-X","utf8",join(import.meta.dirname,"skill-package-fixture.py"),evidenceDir],{windowsHide:true});
  const docs=new Map(["garden","broken","negative","partial","multi","missing","localized","damaged","missing-dep"].map(name=>["/"+name+".zip",readFileSync(join(evidenceDir,name+".zip"))]));
  const checks=[],downloads=[];
  let source,stage,name,subdir,feedback;
  const server=createServer(async(req,res)=>{
    if(req.method==="GET"){
      downloads.push(req.url);res.writeHead(docs.has(req.url)?200:404,{"Content-Type":"application/zip"});res.end(docs.get(req.url));return;
    }
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));
    if(!payload.stream){res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"{}"}}]}));return}
    const last=payload.messages.at(-1);
    if(last.role==="tool")feedback=last.content;
    let tool=null;
    if(stage==="fetch"){
      tool=["web_fetch",{url:source,skill_path:subdir}];stage="install";
    }else if(stage==="public"){
      tool=["web_fetch",{url:"https://github.com/openai/skills",file:"skills/.curated/cli-creator/SKILL.md"}];stage="done";
    }else if(stage==="install"){
      const digest=feedback?.match(/SHA-256 ([a-f0-9]{64})/)?.[1];
      const verification=name==="orchard-test"?{verify_script:"scripts/cli.py",verify_args:["--read","assets/果园.txt"]}:{};
      if(digest)tool=["install_skill",{name,url:source,sha256:digest,...verification}];stage="done";
    }
    const delta=tool?{tool_calls:[{index:0,id:"fixture-"+name+"-"+tool[0],type:"function",function:{name:tool[0],arguments:JSON.stringify(tool[1])}}]}:{content:"已核对工具结果。"};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:tool?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  try {
    const port=server.address().port, origin="http://127.0.0.1:"+port, front="http://127.0.0.1:"+frontendPort;
    const settings=await json("GET","settings");
    await json("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"package-fixture",base_url:origin,api_key_env:"YILIAN_SKILL_FIXTURE_KEY",api_key_ref:null}});
    for(const [permission_id,resource] of [
      ["network.request",{type:"network",host:"127.0.0.1",port,scheme:"http",methods:["GET"],zone:"loopback"}],
      ["filesystem.write",{type:"filesystem",root:workspace,recursive:true}],
    ])await json("POST","security/grants",{permission_id,effect:"allow",resource});
    await json("PUT","security/approval-mode",{mode:"full_approval"});
    async function run(kind,title,selection,expected="install"){
      name=title;source=origin+"/"+kind+".zip";subdir=selection;feedback=null;stage=kind==="github"?"public":"fetch";
      const root=join(workspace,"skills",name);
      const {id}=await json("POST","conversations",{title});
      const next=async(approval,decision="approve")=>events("approvals/"+approval.approval_id+"/"+decision,{conversation_id:id});
      const message=kind==="github" ? "请安装这个技能 https://github.com/openai/skills/tree/main/skills/.curated/cli-creator" : "请安装这个技能并验证它是否能正常使用。"+source;
      const start=await events("chat",{conversation_id:id,message,workspace_mode:"auto"});
      const fetch=start.find(e=>e.type==="approval_required");
      assert.equal(fetch?.tool_name,"web_fetch",JSON.stringify(start.map(e=>[e.type,e.error])));
      assert.equal(fetch.args.bundle,true,JSON.stringify({args:fetch.args,route:start.find(e=>e.type==="interaction_route")}));
      const fetched=await next(fetch);
      if(expected==="fetch")return feedback;
      const install=fetched.find(e=>e.type==="approval_required");
      assert.equal(install?.tool_name,"install_skill",JSON.stringify(fetched.map(e=>[e.type,e.error,e.result?.slice(0,260)]))+" "+feedback?.slice(0,220));
      assert.equal(existsSync(root),false);
      if(expected==="reject"){
        await next(install,"reject");
        assert.equal(existsSync(root),false);return;
      }
      if(kind==="garden"){
        assert.deepEqual(install.args.setup.dependencies,["requirements.txt","package.json"]);
        assert.equal(install.args.setup.steps.filter(step=>step.kind==="smoke").length,2);
        await page.goto(front+"/chat/"+id,{waitUntil:"domcontentloaded"});
        await page.getByRole("button",{name:"查看待确认",exact:true}).click();
        await page.getByText("查看文件与执行命令",{exact:true}).waitFor();
        await page.screenshot({path:join(evidenceDir,"plan.png")});
      }
      const result=await next(install);
      if(expected==="fail"){
        assert.equal(existsSync(root),false);assert.ok(!(await json("GET","skills")).some(s=>s.name===name));
        return feedback;
      }
      assert.ok(existsSync(join(root,"SKILL.md")),JSON.stringify(result.map(e=>[e.type,e.error,e.result?.slice(0,400)]))+" "+feedback?.slice(0,420));
      const installed=(await json("GET","skills")).find(s=>s.name===name);
      assert.equal(installed.verification.sha256,install.args.sha256);
      return {root,report:installed.verification};
    }
    if(!process.argv.includes("--public-only")){
    const {root,report}=await run("garden","garden-kit");
    assert.equal(report.status,"tested");
    assert.equal(readFileSync(join(root,"python-ok.txt"),"utf8"),"orchid");
    assert.equal(readFileSync(join(root,"node-ok.txt"),"utf8"),"orchid");
    assert.equal(readFileSync(join(root,"assets/colors.bin"))[255],255);
    assert.match(readFileSync(join(root,"references/usage.md"),"utf8"),/测试说明/);
    assert.equal(existsSync(join(root,"unexpected.txt")),false);
    assert.deepEqual(downloads,["/garden.zip"]);
    checks.push("完整 Python 和 Node.js 依赖离线安装，两种脚本实际加载依赖和二进制资源，自检成功，未执行 npm postinstall");
    await page.goto(front+"/capabilities?category=skill&skill=garden-kit",{waitUntil:"domcontentloaded"});
    const receipt=page.getByRole("region",{name:"安装验证记录"});
    await receipt.getByText("功能自检已通过",{exact:true}).waitFor();
    await receipt.scrollIntoViewIfNeeded();
    await page.screenshot({path:join(evidenceDir,"verified.png")});
    await page.reload({waitUntil:"domcontentloaded"});await receipt.waitFor();
    checks.push("技能详情重载后保留安装验证记录");
    await run("garden","declined",undefined,"reject");
    assert.match(await run("garden","garden-kit",undefined,"fetch"),/已存在/);
    assert.equal(readFileSync(join(root,"python-ok.txt"),"utf8"),"orchid");
    assert.match(await run("missing-dep","missing-dep",undefined,"fail"),/安装 Python 依赖未通过/);
    checks.push("同名技能保持原样，离线依赖缺少所需版本时不发布半成品");
    assert.match(await run("broken","bad-exit",undefined,"fail"),/7/);
    assert.match(await run("negative","bad-result",undefined,"fail"),/报告执行失败/);
    assert.match(await run("missing","missing-ref",undefined,"fetch"),/missing.py/);
    assert.equal((await run("partial","syntax-only")).report.status,"environment_checked");
    checks.push("拒绝安装、缺文件、自检非零退出和返回失败都不会发布技能，语法通过不会冒充功能通过");
    const second=await run("multi","second","skills/second");
    assert.equal(second.report.files,2);assert.equal(second.report.status,"files_checked");
    assert.deepEqual(readFileSync(join(second.root,"assets/blob.bin")),Buffer.from([0,255]));
    checks.push("多目录压缩包只安装选中技能，保留原始字节");
    const cli=await run("localized","orchard-help");
    assert.equal(cli.report.status,"entry_checked");
    assert.equal(existsSync(join(cli.root,"sample-ok.txt")),false);
    const real=await run("localized","orchard-test");
    assert.equal(real.report.status,"tested");
    assert.equal(readFileSync(join(real.root,"sample-ok.txt"),"utf8"),"passed");
    assert.match(await run("damaged","damaged",undefined,"fail"),/校验失败/);
    checks.push("中文资源、自定义脚本参数和命令行帮助分别核对，自检篡改原资源时撤销此次安装");
    }
    if(process.argv.includes("--public-read")||process.argv.includes("--public-only")){
      await json("POST","security/grants",{permission_id:"network.request",effect:"allow",resource:{type:"network",host:"api.github.com",port:443,scheme:"https",methods:["GET"],zone:"public"}});
      const result=await run("github","public-only",undefined,"fetch");
      assert.ok(result?.includes("整包 SHA-256")&&result?.includes("SKILL.md")&&result?.includes("references/"),result?.slice(0,200));
      assert.ok(!existsSync(join(workspace,"skills","public-only")));
      checks.push("只读获取公开 GitHub 技能子目录并核对文件摘要，未安装或执行第三方代码");
    }
    return {status:"passed",checks};
  }finally{server.closeAllConnections();server.close()}
}
