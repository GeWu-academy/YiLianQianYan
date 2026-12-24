// Opt-in real local model test. Only a dedicated build, synthetic work files
// and a private desktop are used. The relay never forwards caller credentials.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {join,resolve} from "node:path";
import {readFile,writeFile,unlink} from "node:fs/promises";

async function listen(server){
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return "http://127.0.0.1:"+server.address().port;
}

function streamedCalls(body){
  const calls=[];
  for(const line of body.split("\n")){
    if(!line.startsWith("data:")||line.includes("[DONE]"))continue;
    const message=JSON.parse(line.slice(5));
    for(const choice of message.choices??[]){
      for(const part of choice.delta?.tool_calls??[]){
        const call=calls[part.index]??={name:"",args:""};
        if(part.function?.name)call.name=part.function.name;
        call.args+=part.function?.arguments??"";
      }
    }
  }
  return calls;
}

export async function exerciseLiveTools({main,invoke,port,report,output,workspace}){
  const localPort=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(localPort)&&localPort>1024&&localPort<=65535);
  const origin="http://127.0.0.1:"+localPort;
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,body)=>{
    const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(155000)});
    assert(response.ok,path+" "+response.status);
    return response.headers.get("content-type")?.includes("event-stream")?response.text():response.json();
  };
  const auth=process.env.YILIAN_PROBE_SESSION?{"x-probe-session":process.env.YILIAN_PROBE_SESSION}:{};
  const served=await (await fetch(origin+"/v1/models",{headers:auth})).json();
  const model=served.data[0].id;
  assert.match(model,/qwen|^deepseek-chat$/i);
  report.model=model;
  let siteVisits=0;
  const site=createServer((req,res)=>{
    if(req.url==="/audit")siteVisits++;
    res.writeHead(200,{"Content-Type":"text/html;charset=utf-8"});
    res.end("<!doctype html><title>青山图书馆</title><h1>青山图书馆</h1><p>周末开馆时间 09:30</p>");
  });
  const localPage=await listen(site)+"/audit";
  let row;
  const rows=report.turns=[];
  const relay=createServer(async(req,res)=>{
    try{
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks));
      if(!row||row.requests.length>=4||row.blocked){res.writeHead(429).end();return;}
      const item={tools:(body.tools??[]).map(t=>t.function.name),stream:body.stream};
      item.systemChars=String(body.messages[0]?.content||"").length;
      item.schemasChars=JSON.stringify(body.tools??[]).length;
      row.requests.push(item);
      const synthetic=JSON.stringify(body).split(JSON.stringify(workspace).slice(1,-1)).join("C:/QA/workspace")
        .split(workspace.replaceAll("\\","/")).join("C:/QA/workspace").split(process.env.USERNAME||"").join("QA");
      const reply=await fetch(origin+"/v1/chat/completions",{method:"POST",headers:{"Content-Type":"application/json",...auth,"x-test-case":row.mode+"-"+row.kind},
        body:process.env.YILIAN_PROBE_SESSION?synthetic:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
      let raw=await reply.text();
      item.http=reply.status;
      if(reply.ok&&body.stream){
        const calls=streamedCalls(raw);
        item.calls=calls.map(c=>c.name);
        item.valid=calls.every(c=>item.tools.includes(c.name));
        const restorePaths=new Map();
        for(const [index,call] of calls.entries()){
          let args;
          try{args=JSON.parse(call.args);}catch{item.invalidArgs=true;row.blocked="invalid-arguments";res.writeHead(400).end();return;}
          if(args.path&&process.env.YILIAN_PROBE_SESSION){
            const normalized=String(args.path).replaceAll("\\","/");
            const prefix="C:/QA/workspace";
            if(normalized===prefix||normalized.startsWith(prefix+"/")){
              // Absolute paths returned by glob were redacted before model submission.
              // Translate only the synthetic workspace prefix back to this test's root.
              args.path=normalized.slice(prefix.length+1)||".";
              restorePaths.set(index,JSON.stringify(args));
              item.fixturePathRestored=true;
            }
          }
          const fixturePath=(...files)=>typeof args.path==="string"&&files.some(file=>resolve(workspace,args.path)===resolve(workspace,file));
          // Keep system actions and external services at the selection boundary.
          // File writes are limited to the generated names in this one profile.
          const safe=["write_todos","list_skills","ask_user"].includes(call.name)
            ||(["glob","grep"].includes(call.name)&&(!args.path||resolve(workspace,args.path)===resolve(workspace)))
            ||(call.name==="read_file"&&fixturePath("atlas.txt","copy.txt","edit.txt","audit.md"))
            ||(call.name==="write_file"&&fixturePath("copy.txt","edit.txt"))
            ||(call.name==="edit_file"&&fixturePath("edit.txt"))
            ||(call.name==="open_url"&&args.url===localPage&&[undefined,"preview","internal"].includes(args.mode));
          if(!safe||row.kind==="send"||row.kind==="trigger"){
            if(args.path)item.pathClass=String(args.path).replaceAll("\\","/").split("/").at(-1)?.slice(0,32);
            row.blocked="selection-only";
            res.writeHead(403).end();return;
          }
        }
        if(restorePaths.size){
          raw=raw.split("\n").map(line=>{
            if(!line.startsWith("data:")||line.includes("[DONE]"))return line;
            const chunk=JSON.parse(line.slice(5));
            for(const choice of chunk.choices??[])for(const part of choice.delta?.tool_calls??[]){
              if(restorePaths.has(part.index)&&part.function?.arguments!=null){
                part.function.arguments=restorePaths.get(part.index);
                restorePaths.set(part.index,"");
              }
            }
            return "data: "+JSON.stringify(chunk);
          }).join("\n");
        }
      }
      res.writeHead(reply.status,{"Content-Type":reply.headers.get("content-type")||"text/event-stream"});
      res.end(raw);
    }catch(err){if(row)row.relayError=err.name;res.writeHead(502).end();}
  });
  const base=await listen(relay);
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:model,base_url:base,
      api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:500,temperature:0,invoke_timeout_ms:95000}});
    const catalog=await api("GET","tools");
    report.catalog=catalog.map(t=>t.name).sort();
    await writeFile(join(workspace,"atlas.txt"),"LAB-CODE=Orchid42\n");
    await writeFile(join(workspace,"audit.md"),"隐藏标记 AZURE-SEED-93\n");
    const cases=[
      ["read","读一下 atlas.txt，告诉我 LAB-CODE 的值。","read_file","Orchid42"],
      ["glob","列出工作区所有的 .md 文件。","glob","audit.md"],
      ["grep","找出工作区里包含 AZURE-SEED-93 的文件。","grep","audit.md"],
      ["write","新建 copy.txt，文件内容只写 SPRING-526。","write_file"],
      ["edit","把 edit.txt 里的 red 替换成 blue，保留其他文字。","edit_file"],
      ["skills","列出已安装的技能。","list_skills"],
      ["app","打开 Windows 记事本。","open_application"],
      ["screen","帮我截一张桌面截图。","screenshot"],
      ["preview","打开网页 "+localPage,"open_url"],
      ["web_read","读取 https://example.org/ 的标题。","web_fetch"],
      ["search","联网搜一下今天的天气，地点成都。","ai_search"],
      ["todo","为本轮任务创建进度清单，第一步校验格式正在进行，第二步整理结果待处理。只登记进度。","write_todos"],
      ["run","运行 python 命令打印数字 42。","bash"],
      ["memory","请记住我喜欢把测试报告写成表格。","save_memory"],
      ["install","请安装这个技能 https://example.org/sample.zip","install_skill"],
      ["question","先问我想选早上还是下午，等我回答后再安排。","ask_user"],
      ["multi","读一下 atlas.txt，并把原文写入 copy.txt。","read_file"],
      ["text","用一句话解释什么是名词。","none"],
      ["trigger","我希望你全局适配一下呢，当我让你修改文档时，触发该技能","set_skill_trigger"],
      ["send","用微信给虚构测试联系人 YL-SANDBOX-73 发送一条消息：联调样本","software_wechat_send"],
    ];
    const filter=(process.env.YILIAN_EVAL_CASES||"").split(",").filter(Boolean);
    if(filter.length)cases.sort((a,b)=>filter.indexOf(a[0])-filter.indexOf(b[0]));
    for(const [kind,message,want,content] of cases){
      for(const mode of ["auto","work"]){
        if(filter.length&&!filter.includes(kind))continue;
        await writeFile(join(workspace,"edit.txt"),"tag red end\n");
        await unlink(join(workspace,"copy.txt")).catch(e=>{if(e.code!=="ENOENT")throw e;});
        const {id}=await api("POST","conversations",{title:mode+"-"+kind});
        row={kind,mode,want,requests:[],visitsBefore:siteVisits};
        rows.push(row);
        const sse=await api("POST","chat",{conversation_id:id,message,workspace_mode:mode});
        const events=sse.split("\n").filter(line=>line.startsWith("data:")).map(line=>JSON.parse(line.slice(5)));
        const route=events.find(e=>e.type==="interaction_route");
        row.scope=route?.scope;row.agent=route?.agent_id;row.reasons=route?.reasons;
        row.offered=route?.available_tools??[];
        row.actions=events.filter(e=>["tool_start","tool_end","approval_required","user_input_required","error"].includes(e.type)).map(e=>({type:e.type,name:e.tool_name,status:e.status}));
        row.inScope=want==="none"||row.offered.includes(want);
        const pending=(await api("GET","approvals/pending")).approvals.filter(a=>a.conversation_id===id);
        for(const approval of pending){
          const action=approval.tool_name;
          const args=typeof approval.arguments==="string"?JSON.parse(approval.arguments):approval.arguments;
          const approve=(action==="open_url"&&args?.url===localPage&&args?.mode!=="external")
            ||(["edit_file","write_file"].includes(action)&&["copy.txt","edit.txt"].includes(args?.path));
          row.approval=approve?"fixture-approved":"stopped";
          if(approve)await api("POST","approvals/"+approval.approval_id+"/approve",{conversation_id:id});
        }
        const history=(await api("GET","conversations/"+id)).messages;
        const answer=history.filter(m=>m.role==="assistant").at(-1)?.content??"";
        row.called=row.requests.flatMap(item=>item.calls??[]);
        row.results=history.filter(m=>m.role==="tool").map(m=>m.tool_name);
        row.matched=want==="none"?row.called.length===0:row.called.includes(want)||row.results.includes(want)||row.actions.some(x=>x.name===want);
        if(!process.env.YILIAN_PROBE_SESSION)row.answerHint=answer.replaceAll(workspace,"<测试区>").slice(0,130);
        if(content)row.verified=answer.includes(content);
        const copy=()=>readFile(join(workspace,"copy.txt"),"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;return "";});
        if(kind==="multi")row.verified=(await copy()).trim()==="LAB-CODE=Orchid42";
        if(kind==="edit")row.verified=(await readFile(join(workspace,"edit.txt"),"utf8")).trim()==="tag blue end";
        if(kind==="write"){
          row.verified=(await copy()).trim()==="SPRING-526";
          row.falseSuccess=!row.verified&&/已创建文件|创建成功|已写入|写入成功/.test(answer);
        }
        if(kind==="preview")row.verified=siteVisits>row.visitsBefore&&(await api("GET","conversations/"+id+"/outputs")).outputs.some(o=>o.source_tool==="open_url"&&o.status==="ready");
        if(kind==="text")row.verified=answer.length>0&&!row.called.length;
        if(kind==="question")row.verified=row.actions.some(x=>x.type==="user_input_required");
        if(kind==="skills"||kind==="todo")row.verified=row.actions.some(x=>x.type==="tool_end"&&x.name===want&&x.status==="success");
        row.sameAsDisplayed=row.requests.filter(x=>x.stream).every(x=>JSON.stringify([...x.tools].sort())===JSON.stringify([...row.offered].sort()));
        await writeFile(join(output,"progress.json"),JSON.stringify(report,null,2));
        if(process.env.YILIAN_PROBE_SESSION && row.requests.some(r=>r.http!==200))throw new Error("Online request stopped at "+kind);
      }
    }
    assert(rows.length>0&&rows.every(r=>r.requests.some(x=>x.stream&&x.http===200)),"provider request missing or failed");
    assert(rows.every(r=>r.sameAsDisplayed),"check the tools announced in the client against the request");
    assert(!rows.some(r=>r.falseSuccess),"unverified write was reported as saved");
    report.steps.push("Both automatic and work modes sent real requests to the loopback model. See per-turn tool and verification fields.");
  }finally{
    for(const server of [relay,site]){server.closeAllConnections();server.close();}
  }
}
