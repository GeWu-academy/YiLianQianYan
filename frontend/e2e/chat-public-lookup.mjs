// Opt-in Qwen + real public search. Only public questions in the temporary QA profile.
import {once} from "node:events";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";

export async function exercisePublicLookup({main,invoke,port,report,output}){
  const modelPort=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(modelPort)&&modelPort>1024&&modelPort<65536);
  const origin="http://127.0.0.1:"+modelPort;
  const model=(await (await fetch(origin+"/v1/models",{redirect:"error"})).json()).data[0].id;
  assert.match(model,/Qwen/i);
  report.model=model;
  const token=await invoke(main,"get_control_session_token");
  async function api(method,path,body){
    const r=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(140000)});
    assert(r.ok,path+" "+r.status);
    if(!r.headers.get("content-type")?.includes("event-stream"))return r.json();
    return (await r.text()).split("\n").filter(line=>line.startsWith("data:")).map(line=>JSON.parse(line.slice(5)));
  }
  const config=await api("GET","settings");
  await api("PUT","settings",{...config,model:{...config.model,name:model,provider:"openai",
    base_url:origin+"/v1",api_key_ref:null,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",
    max_tokens:650,temperature:0,invoke_timeout_ms:90000}});
  await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
  const cases=report.cases=[];
  const baseline=process.argv.includes("--before-lookup");
  let first;
  const create=async title=>(await api("POST","conversations",{title})).id;
  async function turn(id,mode,message,label){
    const record={mode,message,label};
    cases.push(record);
    const events=await api("POST","chat",{conversation_id:id,message,workspace_mode:mode});
    const route=events.find(e=>e.type==="interaction_route");
    record.offered=route?.available_tools;record.scope=route?.scope;
    record.reasons=route?.reasons;
    record.approvals=[];
    for(let i=0;i<3;i++){
      const pending=(await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id);
      if(!pending)break;
      record.approvals.push([pending.tool_name,pending.arguments?.query]);
      if(pending.tool_name!=="ai_search")break;
      const stream=await api("POST","approvals/"+pending.approval_id+"/approve",{conversation_id:id});
      if(Array.isArray(stream))events.push(...stream);
    }
    record.runs=events.filter(e=>e.type==="tool_end").map(e=>[e.tool_name,e.status,e.result?.slice(0,205)]);
    const conversation=await api("GET","conversations/"+id);
    record.status=conversation.run_status;
    record.answer=events.filter(e=>e.type==="done").at(-1)?.result||
      conversation.messages.filter(m=>m.role==="assistant"&&!m.tool_calls).at(-1)?.content;
    record.error=events.filter(e=>e.type==="error").at(-1)?.error;
    record.history=conversation.messages.filter(m=>m.role==="tool").map(m=>[m.tool_name,m.content?.slice(0,340)]);
    await writeFile(join(output,"progress.json"),JSON.stringify(report,null,2));
    return record;
  }
  const prompt="我是成都信息工程大学的学生，告诉我寒假的起止时间";
  if(process.argv.includes("--lookup-gateway-probe")){
    const provider=createServer(async(req,res)=>{
      const parts=[];for await(const part of req)parts.push(part);
      const previous=JSON.parse(Buffer.concat(parts)).messages.some(m=>m.role==="tool");
      const delta=previous?{content:"fixture-finished"}:{tool_calls:[{index:0,id:"probe-lookup",type:"function",function:{name:"ai_search",arguments:JSON.stringify({query:"成都信息工程大学 2027年 学生寒假 时间",max_results:6})}}]};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:previous?"stop":"tool_calls"}]})+"\n\ndata: [DONE]\n\n");
    });
    provider.listen(0,"127.0.0.1");await once(provider,"listening");
    try{
      await api("PUT","settings",{...config,model:{...config.model,name:"lookup-probe",provider:"openai",base_url:"http://127.0.0.1:"+provider.address().port,api_key_ref:null,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY"}});
      await turn(await create("搜索传输测试"),"auto","请联网搜一下成都信息工程大学寒假时间。","transport");
    }finally{provider.closeAllConnections();provider.close();}
    return;
  }
  for(const mode of ["auto","work"]){
    const id=await create("校历查询 "+mode);
    first??=id;
    await turn(id,mode,prompt,"calendar");
    if(!baseline)await turn(id,mode,"那我什么时候返校报到，哪天开始上课？","followup");
  }
  if(baseline){
    await turn(await create("搜索验证"),"auto","请联网搜一下成都信息工程大学 2027年 学生寒假 时间，给出起止日期和出处。","explicit");
    return;
  }
  await turn(await create("其他学校"),"auto","电子科技大学的学生今年寒假从哪天放到哪天？","other-school");
  await turn(await create("考试日期"),"auto","2027年全国硕士研究生招生考试初试是几号？","exam");
  await turn(await create("明确离线"),"auto","不要联网，帮我写一句关于寒假安排的文案。","offline");
  await invoke(main,"desktop_window_open",{route:"/chat/"+first});
  await main.waitForURL("**/chat/"+first);
  const reply=main.locator(".conversation-message-stack-assistant .conversation-markdown").first();
  await reply.waitFor();
  {
    report.rendered=await reply.innerText();
    report.links=await reply.locator("a[href]").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("href")));
    report.sources=await reply.locator("button[aria-label^='预览来源']").count();
  }
  await writeFile(join(output,"progress.json"),JSON.stringify(report,null,2));
  for(const row of cases){
    const text=(row.answer||"").replaceAll(/\s|\*/g,"");
    if(row.label==="offline"){
      assert(!row.runs.length&&!row.approvals.length&&!row.history.length);
      continue;
    }
    assert(!row.error&&row.status==="completed",row.label+" "+row.mode+" not completed");
    if(row.label==="calendar"){
      assert(/2027年1月18日/.test(text)&&text.includes("2月20日")&&text.includes("34天"),"holiday range or duration missing");
      assert(text.includes("https://"),"missing source");
      assert(row.offered.includes("ai_search"));
    }
    if(row.label==="followup")assert(text.includes("2月21日")&&text.includes("2月22日"),"missing follow-up dates");
    if(row.label==="other-school")assert(text.includes("1月18日")&&text.includes("2月28日"),"another school not verified");
    if(row.label==="exam")assert(text.includes("12月19日")&&/20日/.test(text),"missing national exam dates");
  }
  assert(report.links.length||report.sources);
  report.steps.push("Compared dates, duration and source links in the delivered answer.");
}
