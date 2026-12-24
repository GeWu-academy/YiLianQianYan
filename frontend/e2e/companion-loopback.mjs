// Private Windows desktop and a disposable profile, using an explicitly
// provided local inference port. No external API keys or user conversations.
import assert from "node:assert/strict";

export async function exerciseCompanion({main,invoke,port,report,until}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const local=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(local)&&local>1024&&local<65536);
  const origin="http://127.0.0.1:"+local;
  const info=await (await fetch(origin+"/v1/models",{redirect:"error"})).json();
  const model=info.data[0].id;
  assert.match(model,/qwen/i);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,endpoint,body)=>{
    const res=await fetch("http://127.0.0.1:"+port+"/api/"+endpoint,{
      method,redirect:"error",headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(180000),
    });
    if(!res.ok)throw Error(endpoint+" HTTP "+res.status);
    return res.headers.get("content-type")?.includes("text/event-stream")?res.text():res.json();
  };
  const settings=await api("GET","settings");
  await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:model,
    base_url:origin+"/v1",api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:180,temperature:0,invoke_timeout_ms:120000}});
  const {agents}=await api("GET","agents");
  const ids=agents.filter(a=>a.source==="builtin").map(a=>a.id);
  assert.deepEqual(ids.sort(),["interaction-creative","interaction-development","interaction-general","interaction-research"]);
  const state=report.team={model,roles:ids,turns:[]};
  const cases=[
    ["auto","一共 24 本书，送给同学 5 本。请复核 24 减 5 的结果，只用一句中文回答，无需查询。",/19|十九/],
    ["work","一共 24 本书，送给同学 5 本。请复核 24 减 5 的结果，只用一句中文回答，无需查询。",/19|十九/],
    ["auto","核对 37 加 12 等于多少，只用一句话。",/49|四十九/],
    ["work","请验算 7 乘以 8 的结果，只用一句话，无需查询。",/56|五十六/],
  ];
  async function display(id,record,prompt,expected){
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    await invoke(main,"desktop_window_open",{route:"/chat/"+id});
    await main.waitForURL("**/chat/"+id);
    // Capture copy requests in this test window only.
    await main.evaluate(()=>{
      window.qaCopy=null;
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async t=>{window.qaCopy=t;}}});
    });
    const answer=main.locator(".conversation-message-assistant").last();
    await answer.getByRole("button",{name:"复制回答",exact:true}).click();
    const copied=await until("projected reply",()=>main.evaluate(()=>window.qaCopy));
    record.visible=await answer.innerText();
    record.copied=copied;
    record.projected=record.visible.includes(copied)&&!/<\/?tool_response>|请核验问题中的数量关系/.test(copied+record.visible);
    record.repeatedQuestion=copied.trim()===prompt.trim();
    record.answerMatched=!record.repeatedQuestion&&expected.test(copied)&&expected.test(record.visible);
  }
  for(const [mode,prompt,expected] of cases){
    const {id}=await api("POST","conversations",{title:"协作组回环验证"});
    await api("POST","chat",{conversation_id:id,workspace_mode:mode,workflow_id:"multi-agent",message:prompt});
    const approval=await until("team approval",async()=> (await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id));
    assert.equal(approval.tool_name,"subagent_interaction_research");
    const stream=await api("POST","approvals/"+approval.approval_id+"/approve",{conversation_id:id});
    assert(!stream.includes("proofloop_usage_unavailable"));
    const history=await api("GET","conversations/"+id);
    const reply=history.messages.filter(m=>m.role==="assistant").at(-1)?.content;
    const result=history.messages.find(m=>m.role==="tool");
    assert(result?.content&&!result.content.includes("工具结果验证失败"),"no verified handback");
    state.turns.push({mode,approved:approval.tool_name,handback:result.content.slice(0,280),reply:reply?.slice(0,280),correct:expected.test(reply??"")});
    assert(reply?.trim());
    await display(id,state.turns.at(-1),prompt,expected);
  }
  report.steps.push("本地模型在自动和工作模式经审批完成团队委派与主对话汇总。答案准确性另列。");
  if(process.env.YILIAN_EVAL_TEAM_ROLES==="1"){
    const offline=(await api("POST","conversations",{title:"来源限制核对"})).id;
    const restricted="仅根据这段文案，提取活动地点，只用一句话，无需查询。活动地点是海棠楼。";
    await api("POST","chat",{conversation_id:offline,workspace_mode:"auto",workflow_id:"multi-agent",message:restricted});
    const blocked=(await api("GET","approvals/pending")).approvals.some(a=>a.conversation_id===offline);
    const direct=await api("GET","conversations/"+offline);
    state.offline={delegationPending:blocked,toolCalls:direct.messages.filter(m=>m.role==="tool").length,
      reply:direct.messages.filter(m=>m.role==="assistant").at(-1)?.content};
    assert(!blocked&&state.offline.toolCalls===0&&state.offline.reply?.trim());
    state.specialists=[];
    for(const [mode,role,message,expected] of [
      ["auto","creative","文案写着「活动地点是海棠楼」。请复核活动地点，只用一句话，无需查询。",/海棠楼/],
      ["work","development","代码片段为 const color = 'blue'; 请复核 color 的值，只用一句话，无需查询。",/blue|蓝色/i],
    ]){
      const {id}=await api("POST","conversations",{title:"分工与工具核对"});
      await api("POST","chat",{conversation_id:id,workspace_mode:mode,workflow_id:"multi-agent",message});
      const pending=(await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id);
      const item={mode,role,requested:pending?.tool_name};
      state.specialists.push(item);
      if(!pending){
        item.reply=(await api("GET","conversations/"+id)).messages.filter(m=>m.role==="assistant").at(-1)?.content;
        item.matched=false;
        continue;
      }
      assert.equal(item.requested,"subagent_interaction_"+role);
      await api("POST","approvals/"+pending.approval_id+"/approve",{conversation_id:id});
      const history=await api("GET","conversations/"+id);
      item.handback=history.messages.find(m=>m.role==="tool")?.content?.slice(0,220);
      item.reply=history.messages.filter(m=>m.role==="assistant").at(-1)?.content?.slice(0,220);
      await display(id,item,message,expected);
      item.matched=item.answerMatched&&item.projected;
    }
    assert(state.specialists.every(t=>t.handback&&t.reply),"missing specialist handback or reply");
  }
  assert(state.turns.every(t=>t.projected&&!t.repeatedQuestion),"visible reply or copy repeated the request or included protocol metadata");
  if(state.specialists)assert(state.specialists.every(t=>t.matched),"specialist content missing or repeated the request");
}
