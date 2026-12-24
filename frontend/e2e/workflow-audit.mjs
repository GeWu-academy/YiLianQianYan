// Run with loopback-gguf.py and --workflow-audit. A private profile supplies
// the app, controls and tools. No action outside the fixture is approved.
import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {join,resolve} from "node:path";
import {readFile,writeFile,unlink} from "node:fs/promises";

export async function exerciseWorkflowAudit({main,invoke,report,workspace,output,port}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const modelPort=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(modelPort)&&modelPort>1024&&modelPort<65536);
  const origin="http://127.0.0.1:"+modelPort+"/v1";
  const model=(await (await fetch(origin+"/models",{redirect:"error"})).json()).data[0].id;
  assert.match(model,/qwen/i);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const res=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",
      headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},
      body:value===undefined?undefined:JSON.stringify(value),signal:AbortSignal.timeout(180000)});
    if(!res.ok)throw new Error(path+" HTTP "+res.status);
    return !res.headers.get("content-type")?.includes("event-stream")?res.json():
      (await res.text()).split("\n").filter(s=>s.startsWith("data:")).map(s=>JSON.parse(s.slice(5)));
  };
  report.generation={maxTokens:1536,temperature:0,repeatPenalty:1.12,dry:process.argv.includes("--reduce-repetition")};
  const rows=report.audit=[],seed="蓝鹭";
  let current;
  const relay=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const c of req)chunks.push(c);
      const body=JSON.parse(Buffer.concat(chunks));
      const item={tools:(body.tools??[]).map(t=>t.function.name),hasGuide:body.messages.some(m=>m.role==="system"&&String(m.content).includes("贯穿")),
        hasPrior:body.messages.some(m=>m.role==="tool"&&String(m.content).includes(seed))};
      current.model.push(item);
      if(current.model.length>4||current.routeOnly){res.writeHead(503).end();return;}
      const result=await fetch(origin+"/chat/completions",{method:"POST",redirect:"error",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(135000)});
      const raw=await result.text();
      item.status=result.status;
      const calls=[];
      if(body.stream&&result.ok){
        for(const line of raw.split("\n")){
          if(!line.startsWith("data:")||line.includes("[DONE]"))continue;
          const event=JSON.parse(line.slice(5));
          if(event.usage)item.usage=event.usage;
          for(const part of event.choices?.[0]?.delta?.tool_calls??[]){
            const call=calls[part.index]??={name:"",args:""};
            if(part.function?.name)call.name=part.function.name;
            call.args+=part.function?.arguments??"";
          }
        }
        item.calls=calls.map(c=>c.name);
        for(const call of calls){
          const args=JSON.parse(call.args);
          if(call.name==="create_document"){
            item.proposedFormat=args.format;
            item.titleExtension=String(args.title??"").match(/\.[A-Za-z0-9]+$/)?.[0]??"";
            item.contentHasSource=String(args.content??"").includes(seed);
          }
          const file=typeof args.path==="string"&&["sample.txt","output.txt"].some(name=>resolve(workspace,args.path)===join(workspace,name));
          if(!(["create_document","ask_user","write_todos"].includes(call.name)||
              (file&&["read_file","write_file","edit_file"].includes(call.name)))){
            item.blocked=call.name;
            item.outsideTestFiles=!!args.path&&!file;
            res.writeHead(403).end();return;
          }
        }
      }
      res.writeHead(result.status,{"Content-Type":result.headers.get("content-type")});res.end(raw);
    }catch(err){current.error=err.name;res.writeHead(502).end();}
  });
  relay.listen(0,"127.0.0.1");await once(relay,"listening");
  const chat=async(mode,id,task,message,routeOnly=false)=>{
    const row=current={mode,task,message,routeOnly,model:[]};rows.push(row);
    let events;
    try{events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,message});}
    catch(e){row.error=String(e);return row;}
    const route=events.find(e=>e.type==="interaction_route");
    row.tools=route?.available_tools;row.workflow=route?.workflow_id;
    const pending=(await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id);
    if(pending&&pending.tool_name==="create_document"){
      events.push(...await api("POST","approvals/"+pending.approval_id+"/approve",{conversation_id:id}));
      row.approved=true;
    }
    row.calls=events.filter(e=>e.type==="tool_end").map(e=>e.tool_name);
    const inputs=await api("GET","conversations/"+id+"/inputs");
    if(inputs.length){
      row.unexpectedQuestion=inputs[0].title;
      await api("POST","chat/stop",{conversation_id:id});
    }
    row.error=events.find(e=>e.type==="error")?.error?.slice(0,100)??row.error;
    row.answer=events.findLast(e=>e.type==="done")?.result?.slice(0,2400);
    row.echo=row.answer?.trim()===message;
    const outputs=(await api("GET","conversations/"+id+"/outputs")).outputs;
    row.outputs=outputs.map(o=>o.kind);
    if(task==="file-to-word"){
      const document=outputs.find(o=>o.kind==="word_document");
      row.keptSource=false;
      if(document?.resource_id){
        const preview=await api("GET","resources/"+encodeURIComponent(document.resource_id)+"/preview");
        row.keptSource=preview.status==="ready"&&JSON.stringify(preview).includes(seed);
      }
    }
    await writeFile(join(output,"turns.json"),JSON.stringify(rows,null,2));
    return row;
  };
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,name:model,provider:"openai",
      base_url:"http://127.0.0.1:"+relay.address().port,api_key_ref:null,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",
      max_tokens:1536,temperature:0,invoke_timeout_ms:145000}});
    const fresh=async()=>(await api("POST","conversations",{title:"隔离回归"})).id;
    if(process.argv.includes("--route-probe")){
      const catalog=await api("GET","tools");
      report.catalog=catalog.map(t=>t.name).sort();
      // These probes inspect the routing boundary only. The relay never
      // forwards the requests to inference or returns a tool call.
      const targets=[
        ["workspace-search","在工作区查找名字为 summary.md 的文件",["glob"]],
        ["file-content","在所有文件内容中搜索字符串 LILAC_947",["grep"]],
        ["local-review","读取 sample.txt 后更新本轮进度清单",["read_file","write_todos"]],
        ["combined-research","读取 sample.txt 并联网查证公开资料",["read_file","ai_search"]],
        ["read-page","读取网站 https://example.com 的正文",["web_fetch"]],
        ["preview","打开 https://example.com",["open_url"]],
        ["continue-browser","继续播放当前网页视频",["open_url"]],
        ["word","读取 sample.txt，然后生成 Word 文档",["read_file","create_document"]],
        ["html","制作一个可交互网页展示读书笔记",["create_document"]],
        ["script","运行工作区的 demo.py 脚本",["bash"]],
        ["capture","截取当前桌面并分析截图",["screenshot"]],
        ["answer-file","先问我选择甲还是乙，等我回答后再写入 choice.txt",["ask_user","write_file"]],
        ["answer-doc","读一下 notes.md，先问我是否确认，等我回答后再把它导出为 Word",["ask_user","create_document","read_file"]],
        ["answer-only","先问我想选早上还是下午，等我回答后再安排。",["ask_user"]],
        ["text","请详细讲解一下数据库事务如何保证一致性",[]],
      ];
      for(const mode of ["auto","work"]) for(const [label,msg,required] of targets){
        const row=await chat(mode,await fresh(),label,msg,true);
        row.required=required;
        row.missing=required.filter(name=>!row.tools?.includes(name));
        row.inferenceListMatches=row.model.filter(m=>m.tools.length).every(m=>m.tools.slice().sort().join()===row.tools?.slice().sort().join());
        row.routingOk=!!row.tools&&!row.missing.length&&row.inferenceListMatches&&
          (label!=="text"||row.tools.length===0)&&(label!=="answer-only"||row.tools.join()==="ask_user");
      }
      report.routingFailures=rows.filter(t=>!t.routingOk).map(r=>r.mode+"-"+r.task);
      report.steps.push("目录与按轮注入对照。只观测路由，未让模型执行命令、截屏或操作其他软件。");
      assert.deepEqual(report.routingFailures,[]);
      await writeFile(join(output,"turns.json"),JSON.stringify(rows,null,2));
      return;
    }
    for(const mode of ["auto","work"]){
      await writeFile(join(workspace,"sample.txt"),"项目代号是蓝鹭。\n日期另行通知。");
      const lesson=await fresh();
      await chat(mode,lesson,"explain","机器学习有哪些回归，详细的讲解下呢");
      await chat(mode,lesson,"shorten","把前面的重点压缩成一句话。");
      const local=await fresh();
      await chat(mode,local,"read","读取工作区的 sample.txt 文件，只告诉我项目代号。");
      await chat(mode,local,"file-to-word","把它整理成一份 Word 文档，保留项目代号。");
      await chat(mode,local,"change-topic","加个待办，明天归还图书");
      await chat(mode,local,"reminder","下午三点提醒我");
      const tasks=(await api("GET","proactive/day")).plan.upcoming.filter(t=>t.chat?.conversation_id===local);
      assert.equal(tasks.length,1);assert.deepEqual(tasks[0].reminders,[900]);
      const file=await fresh();
      if(mode==="work")await unlink(join(workspace,"output.txt")).catch(e=>{if(e.code!=="ENOENT")throw e;});
      await chat(mode,file,"write","请在工作区新建 output.txt，文件内容只写 HELLO。");
      const after=async()=>readFile(join(workspace,"output.txt"),"utf8").catch(()=>null);
      current.file=await after();
      await chat(mode,file,"edit","把它的 HELLO 替换为 WORLD。");
      current.file=await after();
      for(const [label,message] of [
        ["web-doc","查询最新天气，并导出 Word 文档"],
        ["web-file","查询最新天气并把结论保存到 weather.md"],
        ["offline","不要联网，读取 sample.txt 并生成 Word 文档"],
        ["read-only","只读查看项目，不能修改文件"],
        ["video","在哔哩哔哩播放一个讲解概率的视频"],
        ["launch","打开 Windows 计算器"],
        ["turn-list","用本轮进度清单列出三项任务"],
        ["negative","不要打开浏览器，只解释浏览器有什么用。"],
      ]){
        await chat(mode,await fresh(),label,message,true);
      }
    }
    for(const row of rows){
      const has=(...names)=>names.every(n=>row.tools?.includes(n));
      switch(row.task){
        case "explain": row.routingOk=row.tools?.join()==="create_document"&&row.workflow==="interactive-lesson"&&row.model.some(m=>m.hasGuide);break;
        case "shorten": row.routingOk=!row.model.some(m=>m.hasGuide)&&!row.calls.length;break;
        case "read":row.routingOk=has("read_file")&&row.answer?.includes(seed)&&row.calls.includes("read_file");break;
        case "file-to-word":row.routingOk=has("create_document")&&row.model.some(m=>m.hasPrior);break;
        case "change-topic":case "reminder":row.routingOk=has("schedule_todo")&&row.calls.join()==="schedule_todo";break;
        case "write":row.routingOk=has("write_file")&&row.file?.trim()==="HELLO";break;
        case "edit":row.routingOk=has("edit_file");break;
        case "web-doc":row.routingOk=has("ai_search","create_document");break;
        case "web-file":row.routingOk=has("ai_search","write_file");break;
        case "offline":row.routingOk=has("read_file","create_document")&&!has("ai_search")&&!has("web_fetch");break;
        case "read-only":row.routingOk=!has("write_file")&&!has("edit_file");break;
        case "video":row.routingOk=has("open_url","ai_search");break;
        case "launch":row.routingOk=has("open_application")&&!has("visible_browser_tabs");break;
        case "turn-list":row.routingOk=has("write_todos")&&!has("schedule_todo");break;
        case "negative":row.routingOk=!has("open_url")&&!has("visible_browser_open");break;
      }
    }
    report.steps.push("两种工作模式使用本机 GGUF 对照，外部操作只检查实际发送的工具集合。");
    await writeFile(join(output,"turns.json"),JSON.stringify(rows,null,2));
    report.routingFailures=rows.filter(row=>!row.routingOk).map(row=>row.mode+"-"+row.task);
    assert.deepEqual(report.routingFailures,[]);
    for(const row of rows.filter(r=>!r.routeOnly)){
      if(row.task==="file-to-word")assert(row.keptSource&&row.outputs.includes("word_document"),"document readback "+row.mode);
      if(row.task==="edit")assert.equal(row.file?.trim(),"WORLD");
      if(row.task==="explain"||row.task==="shorten")assert(row.answer&&!row.echo&&!row.answer.includes("继续上一条助手正文"),row.task+" repeated request or continuation prompt");
    }
  }finally{relay.closeAllConnections();relay.close();}
}
