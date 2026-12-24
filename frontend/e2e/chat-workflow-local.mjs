// Opt-in desktop integration with a loopback model, synthetic tasks and disposable SQLite.
import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {join,resolve} from "node:path";
import {readFile,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";

export async function exerciseLocalWorkflow({main,invoke,port,workspace,until,output,report}){
  const modelPort=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(modelPort)&&modelPort>1024&&modelPort<65536);
  const origin="http://127.0.0.1:"+modelPort;
  const model=(await (await fetch(origin+"/v1/models",{redirect:"error"})).json()).data[0].id;
  assert.match(model,/Qwen/i);
  const token=await invoke(main,"get_control_session_token");
  async function api(method,path,body,expected=200){
    const r=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(180000)});
    assert(expected===200?r.ok:r.status===expected,path+" "+r.status);
    if(expected!==200)return;
    if(!r.headers.get("content-type")?.includes("event-stream"))return r.json();
    return (await r.text()).split("\n").filter(line=>line.startsWith("data:")).map(line=>JSON.parse(line.slice(5)));
  }
  let savedChat;const questions=new Map();
  const turns=report.turns=[],requests=report.modelRequests=[];
  report.model=model;
  let stage="setup";
  const relay=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const part of req)chunks.push(part);
      const body=JSON.parse(Buffer.concat(chunks));
      const answerText=body.messages?.at(-1)?.role==="user"?String(body.messages.at(-1).content):"";
      const combined=answerText.includes("已选择：下午")&&answerText.includes("请安排在下午，给出15分钟的复习计划。");
      const trace={stage,tools:(body.tools??[]).map(t=>t.function.name),stream:body.stream,
        gotAnswer:combined||body.messages?.some(m=>m.role==="tool"&&m.name==="ask_user")||false,
        gotSelectedLabel:combined||body.messages?.some(m=>m.role==="tool"&&m.name==="ask_user"&&String(m.content).includes('"selected_label":"下午"'))||false,
        privateRecall:body.messages?.some(m=>m.role==="system"&&String(m.content).includes("术语标成蓝色"))??false,
        recalled:body.messages?.some(m=>m.role==="system"&&String(m.content).includes("测试报告写成表格"))??false};
      requests.push(trace);
      if(requests.filter(t=>t.stage===stage).length>5){res.writeHead(429).end();return;}
      const reply=await fetch(origin+"/v1/chat/completions",{method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
      const raw=await reply.text();trace.http=reply.status;
      const calls=[];
      if(reply.ok&&body.stream){
        for(const line of raw.split("\n")){
          if(!line.startsWith("data:")||line.includes("[DONE]"))continue;
          for(const choice of JSON.parse(line.slice(5)).choices??[])for(const part of choice.delta?.tool_calls??[]){
            const call=calls[part.index]??={name:"",args:""};
            if(part.function?.name)call.name=part.function.name;
            call.args+=part.function?.arguments??"";
          }
        }
        trace.calls=calls.map(c=>c.name);
        for(const call of calls){
          const args=JSON.parse(call.args);
          const fixture=typeof args.path==="string"&&resolve(workspace,args.path)===resolve(workspace,"choice.txt");
          if(!["ask_user","save_memory","update_memory","write_todos","schedule_todo"].includes(call.name)&&
            !(fixture&&["read_file","write_file","edit_file"].includes(call.name))&&
            !(["glob","grep"].includes(call.name)&&(!args.path||resolve(workspace,args.path)===workspace))){
            trace.blocked=call.name;res.writeHead(403).end();return;
          }
        }
      }
      res.writeHead(reply.status,{"Content-Type":reply.headers.get("content-type")});res.end(raw);
    }catch(e){report.relayError=e.name;res.writeHead(502).end();}
  });
  relay.listen(0,"127.0.0.1");await once(relay,"listening");
  const conversation=async title=>(await api("POST","conversations",{title})).id;
  const pending=id=>api("GET","conversations/"+id+"/inputs");
  const memories=()=>api("GET","memories");
  const snapshot=()=>writeFile(join(output,"progress.json"),JSON.stringify(report,null,2));
  async function chat(id,mode,message,kind){
    stage=mode+"-"+kind;
    const events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,message});
    const row={stage,tools:events.find(e=>e.type==="interaction_route")?.available_tools,
      calls:events.filter(e=>e.type==="tool_end").map(e=>[e.tool_name,e.status]),
      waiting:(await pending(id)).length,answer:events.find(e=>e.type==="done")?.result?.slice(0,180),
      failed:events.some(e=>e.type==="error")};
    turns.push(row);await snapshot();return row;
  }
  async function verifyContinuations(){
    const scenarios=report.scenarios=[];
    const perform=async(name,work)=>{
      const result={name};
      scenarios.push(result);
      stage=name;
      try{await work(result);result.ok=true;}
      catch(e){result.ok=false;result.error=String(e).slice(0,260);}
      await snapshot();
    };
    const go=async id=>{
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);
    };
    const respond=(item,choice,extra="",status=200)=>api("POST","conversation-inputs/"+item.question_id+"/answer",
      {revision:item.revision,option_id:choice?.id,text:extra},status);
    const requireAnswer=async id=>{
      const q=(await pending(id))[0];
      assert(q,"No pending input");
      return q;
    };
    const getGov=id=>api("GET","memories/"+id+"/governance");
    const first=(await memories()).find(m=>m.content.includes("测试报告"));
    await perform("saved-link",async s=>{
      await go(savedChat);
      const link=main.getByRole("link",{name:/查看记忆/}).first();
      await link.waitFor();
      const href=await link.getAttribute("href");
      assert.equal(new URL(href,main.url()).searchParams.get("record"),first.id);
      await link.click();
      await main.waitForURL(url=>url.pathname==="/memory"&&url.searchParams.get("record")===first.id);
      s.opened=true;
    });
    for(const mode of ["work","auto"]){
      await perform("recall-"+mode,async s=>{
        const id=await conversation("偏好回读 "+mode);
        const result=await chat(id,mode,"我喜欢把测试报告写成什么格式？只回答格式。","recall");
        s.injected=requests.some(r=>r.stage===result.stage&&r.stream&&r.recalled);
        s.response=result.answer;
        assert(s.injected&&result.answer?.includes("表格"));
      });
      await perform("resume-"+mode,async s=>{
        const id=questions.get(mode);
        const q=await requireAnswer(id);
        assert.deepEqual(q.options.map(o=>o.label),["早上","下午"]);
        const selected=q.options[1];
        if(mode==="work"){
          await go(id);
          const card=main.getByRole("region",{name:"需要补充信息"});
          const radio=card.getByRole("radio",{name:/下午/});
          await radio.check();
          await card.getByRole("textbox").fill("请安排在下午，给出15分钟的复习计划。");
          await go(savedChat);
          await go(id);
          await card.waitFor();
          assert(await radio.isChecked());
          s.switched=true;
          await main.reload({waitUntil:"domcontentloaded"});
          await card.waitFor();
          await until("draft restored",async()=>await radio.isChecked()&&
            (await card.getByRole("textbox").inputValue()).includes("15分钟"));
          s.restored=true;
          await card.getByRole("button",{name:"回答并继续",exact:true}).click();
          await card.waitFor({state:"hidden",timeout:120000});
          await main.waitForFunction(()=>document.querySelector(".conversation-message-stack-assistant .conversation-markdown")?.innerText.includes("下午"),null,{timeout:90000});
          await until("settled answer",async()=> (await api("GET","conversations/"+id)).run_status==="completed");
          s.draftCleared=await main.evaluate(()=>Object.keys(sessionStorage).every(key=>!key.startsWith("ylqy.awaiting-answer:")));
          assert(s.draftCleared);
        }else await respond(q,selected,"请安排在下午，给出15分钟的复习计划。");
        const history=await api("GET","conversations/"+id);
        const reply=history.messages.filter(m=>m.role==="assistant").at(-1);
        s.output=reply?.content?.slice(0,160);
        s.pending=(await pending(id)).length;
        s.answerInRequest=requests.some(r=>r.stage===s.name&&r.gotAnswer&&r.stream);
        s.labelReceived=requests.some(r=>r.stage===s.name&&r.gotSelectedLabel&&r.stream);
        s.pairs=history.messages.filter(m=>m.role==="tool"&&m.tool_call_id===q.tool_call_id).length;
        await respond(q,selected,"",409);
        s.rejectedDuplicate=true;
        assert.equal(s.pairs,1);assert.equal(s.pending,0);assert(s.answerInRequest);assert(s.labelReceived);assert(s.output?.includes("下午")&&!s.output.includes("<tool_call>"));
      });
      await perform("linked-agenda-"+mode,async s=>{
        const id=await conversation("选时间 "+mode);
        const source="给今天加个待办：复习英语，先问我选上午10点还是下午3点，等我回答后再提醒";
        const list=async()=> (await api("GET","proactive/day")).plan.upcoming.filter(item=>item.chat?.conversation_id===id);
        await chat(id,mode,source,"agenda");
        const q=await requireAnswer(id);
        assert.equal((await list()).length,0);
        const events=await respond(q,q.options[1]);
        s.reply=events.find(e=>e.type==="done")?.result;
        const tasks=await list();
        assert.equal(tasks.length,1);
        assert.equal(tasks[0].title,"复习英语");
        assert.deepEqual(tasks[0].reminders,[900]);
        await respond(q,q.options[1],"",409);
        assert.equal((await list()).length,1);
        s.reminders=tasks[0].reminders;
      });
      await perform("answer-to-file-"+mode,async s=>{
        const id=await conversation("答后写入 "+mode);
        const path=join(workspace,"choice.txt");
        if(existsSync(path))await writeFile(path,"before");
        const initial=await chat(id,mode,"先问我选择甲还是乙，等我回答后再把答案写入 choice.txt。文件里只写所选的汉字。","file");
        assert(initial.tools.includes("write_file"));
        const q=await requireAnswer(id);
        assert(!existsSync(path)||await readFile(path,"utf8")==="before");
        stage=s.name;
        const events=await respond(q,q.options[mode==="auto"?0:1]);
        s.expected=mode==="auto"?"甲":"乙";
        s.actual=existsSync(path)?(await readFile(path,"utf8")).trim().slice(0,64):null;
        s.reply=events.find(e=>e.type==="done")?.result?.slice(0,160);
        assert.equal(s.actual,s.expected);
        assert.equal((await pending(id)).length,0);
      });
    }
    await perform("cancel",async s=>{
      const id=await conversation("取消等待");
      await chat(id,"work","先问我标题，等我回答后再写入 choice.txt。","cancel");
      const q=await requireAnswer(id);
      const path=join(workspace,"choice.txt");
      const read=()=>existsSync(path)?readFile(path,"utf8"):Promise.resolve("");
      const before=await read();
      await api("POST","chat/stop",{conversation_id:id});
      await until("cancelled",async()=>!(await pending(id)).length);
      await respond(q,undefined,"不应写入",409);
      s.unchanged=before===await read();
      assert(s.unchanged);
    });
    await perform("free-text",async s=>{
      const id=await conversation("自由回复");
      const start=await chat(id,"auto","先问我报告的标题，等我回复后再用这个标题写一句开场白。","free");
      const q=await requireAnswer(id);
      assert.equal(start.waiting,1);assert.equal(q.kind,"text");
      stage=s.name;
      const events=await respond(q,undefined,"海岸试验");
      s.output=events.find(e=>e.type==="done")?.result?.slice(0,150);
      assert.equal((await pending(id)).length,0);
      assert(s.output?.includes("海岸试验"));
    });
    await perform("memory-edit",async s=>{
      const id=await conversation("更正偏好");
      const before=await getGov(first.id);
      await chat(id,"work","把之前记住的我喜欢把测试报告写成表格改成我喜欢把测试报告写成清单。","correct");
      const current=await getGov(first.id);
      assert.equal(current.revision,before.revision+1);
      assert.equal(current.scope,"profile");
      assert.equal((await memories()).find(m=>m.id===first.id)?.content,"我喜欢把测试报告写成清单");
      await chat(id,"auto","忘掉我喜欢把测试报告写成清单。","withdraw");
      const end=await getGov(first.id);
      s.revisions=[before.revision,current.revision,end.revision];s.status=end.status;
      assert.equal(end.status,"withdrawn");
      assert(!(await memories()).some(m=>m.id===first.id));
      await go(id);
      await main.getByRole("link",{name:/查看纠正记录/}).first().waitFor();
      await main.getByRole("link",{name:/查看撤回记录/}).first().waitFor();
      s.receipts=true;
    });
    await perform("private-scope",async s=>{
      const id=await conversation("本次对话");
      const reply=await chat(id,"auto","仅在本对话记住，我喜欢把术语标成蓝色。","private");
      const entry=(await memories()).find(m=>m.content.includes("术语标成蓝色"));
      assert(entry,"conversation preference not found");
      const governance=await getGov(entry.id);
      assert.equal(governance.scope,"conversation:"+id);
      s.scope="conversation";
      const other=await conversation("不同会话");
      const result=await chat(other,"auto","我之前指定把术语标成什么颜色？","private-recall");
      s.leaked=requests.some(r=>r.stage===result.stage&&r.privateRecall);
      assert(!s.leaked);
    });
    await perform("no-memory",async s=>{
      const id=await conversation("临时内容");
      await chat(id,"work","只在本轮用这个偏好，不要记住我喜欢用圆形图标。","temporary");
      assert(!(await memories()).some(m=>m.content.includes("圆形图标")));
      s.unchanged=true;
    });
    assert(scenarios.every(s=>s.ok),scenarios.filter(s=>!s.ok).map(s=>s.name).join(","));
  }
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,name:model,provider:"openai",
      base_url:"http://127.0.0.1:"+relay.address().port,api_key_ref:null,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",
      max_tokens:520,temperature:0,invoke_timeout_ms:96000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    const baseline=process.argv.includes("--before-workflows");
    const preference="请记住我喜欢把测试报告写成表格。";
    const pick="先问我想选早上还是下午，等我回答后再安排。";
    for(const mode of ["work","auto"]){
      const mem=await conversation("记忆 "+mode);
      savedChat??=mem;
      const result=await chat(mem,mode,preference,"save");
      result.saved=(await memories()).filter(m=>m.content.includes("测试报告")).length;
      const id=await conversation("等待回复 "+mode);
      questions.set(mode,id);
      const asked=await chat(id,mode,pick,"question");
      await snapshot();
      if(!baseline){
        assert.equal(result.saved,1);
        assert.equal(asked.waiting,1);
      }
    }
    if(!baseline)await verifyContinuations();
    await snapshot();
  }finally{relay.closeAllConnections();relay.close();}
}
