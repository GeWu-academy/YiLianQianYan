// Only synthetic conversations in a temporary profile on a private Windows desktop.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {createHash,randomUUID} from "node:crypto";
import {readFile,realpath} from "node:fs/promises";
import {basename,dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {asReply} from "./annotation-context.mjs";

export async function exerciseFollowContext({main,invoke,port,report,output,fixtureData}){
  const dir=await realpath(fixtureData);
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  assert(basename(dirname(dir)).startsWith("yilian-widget-release-"));
  assert.equal(dirname(dirname(dir)),await realpath(tmpdir()));
  const registry=JSON.parse(await readFile(join(dir,"profile-registry.json"),"utf8"));
  const file=await realpath(join(dir,"profiles",registry.profiles[registry.active_profile_id].directory_name,"app.db"));
  assert.equal(dirname(dirname(dirname(file))),dir);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const res=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",
      signal:AbortSignal.timeout(30000),headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},
      body:value===undefined?undefined:JSON.stringify(value)});
    if(!res.ok)throw Error(path+" "+res.status+" "+(await res.text()).slice(0,140));
    return res.headers.get("content-type")?.includes("event-stream")?res.text():res.json();
  };
  const post=body=>api("POST","proactive",body);
  const records=report.followUp=[];
  const service=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks));
    const system=data.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
    records.push({stream:!!data.stream,subject:system.includes("计算机网络"),other:system.includes("课程设计"),
      oldGuess:system.includes("交付内容和确认人"),secret:system.includes("私人测试标记"),tools:data.tools?.length??0});
    res.writeHead(200,{"Content-Type":data.stream?"text/event-stream":"application/json"}).end(asReply(data.stream?"受控模型答复。":"{}",!!data.stream));
  });
  const db=new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=5000");
  const digest=value=>createHash("sha256").update(value).digest("hex");
  const status=()=>JSON.parse(db.prepare("SELECT payload FROM proactive_activity WHERE singleton=1").get().payload);
  const store=value=>db.prepare("UPDATE proactive_activity SET payload=? WHERE singleton=1").run(JSON.stringify(value));
  const anchor="记到待办事项去",original="记一下，下周3考计算机网络",question="这件事是啥，它的上文是啥内容";
  const t=Date.now()-150000;
  const add=(chat,role,text,at,id=randomUUID(),calls=null,callid=null,name=null)=>{
    db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at,tool_calls,tool_call_id,tool_name) VALUES(?,?,?,?,?,?,?,?)")
      .run(id,chat,role,text,at,calls,callid,name);
    if(role!=="tool"&&text)db.prepare("INSERT OR IGNORE INTO memory_activity VALUES(?,?,?,?,?,?)")
      .run("message:"+id,role==="user"?"chat_message":"assistant_message",at,text,chat,id);
    return id;
  };
  const open=async id=>{
    await invoke(main,"desktop_window_open",{route:"/chat/"+id});
    await main.waitForURL("**/chat/"+id);
    await main.reload({waitUntil:"domcontentloaded"});
    await main.locator(".conversation-message-list").waitFor();
    await main.waitForTimeout(650);
  };
  const ask=async(id,mode,text)=>{
    const info=await api("GET","conversations/"+id);
    const start=info.messages.length;
    await api("PUT","conversations/"+id+"/mode",{mode});
    await open(id);
    const field=main.locator(".composer-card textarea").last();
    await field.fill(text);
    await main.locator('.composer-card button[aria-label="发送消息"]:enabled').waitFor();
    await main.waitForTimeout(260);
    const [req]=await Promise.all([main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat"),field.press("Enter")]);
    assert.equal(req.postDataJSON().workspace_mode,mode);
    const end=Date.now()+30000;
    while(Date.now()<end){
      const saved=await api("GET","conversations/"+id);
      if(saved.run_status==="completed"&&saved.messages.length>=start+2){
        const answer=saved.messages.slice(start).findLast(m=>m.role==="assistant"&&m.content);
        assert(answer);
        const view=main.locator('article[data-message-id="'+answer.id+'"]');
        await view.waitFor();await main.waitForTimeout(440);
        return {view,text:answer.content};
      }
      if(["failed","waiting_input","waiting_approval"].includes(saved.run_status))throw Error(saved.run_status);
      await main.waitForTimeout(180);
    }
    throw Error("answer timeout");
  };
  try{
    service.listen(0,"127.0.0.1");await once(service,"listening");
    const config=await api("GET","settings");
    await api("PUT","settings",{...config,model:{...config.model,name:"test-only",provider:"openai",
      base_url:"http://127.0.0.1:"+service.address().port,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    const settings=(await api("GET","proactive")).settings;
    await post({action:"configure",settings:{...settings,enabled:true,paused:false,dialogue:true,idle_review:false,
      sources:["conversation"],model_review:false,quiet_start:0,quiet_end:0,tone:"companion"}});
    const make=async title=>(await api("POST","conversations",{title})).id;
    const a=await make("课程复习"),b=await make("另一个话题"),c=await make("孤立短句");
    add(c,"user",anchor,t);
    add(b,"user","私人测试标记，记下来不要跟进",t);
    add(b,"user","记一下，明天交课程设计",t+1);
    add(b,"user",anchor,t+2);
    const subject=add(a,"user",original,t);
    add(a,"assistant","我推测应该是12月23日。",t+10);
    const cue=add(a,"user",anchor,t+18000);
    const args={kind:"single_choice",title:"具体时间是几点？",options:[{id:"a",label:"上午8点"},{id:"b",label:"只知道日期，时间不确定"}]};
    add(a,"assistant","",t+18002,randomUUID(),JSON.stringify([{id:"timing",type:"function",function:{name:"ask_user",arguments:JSON.stringify(args)}}]));
    add(a,"tool",JSON.stringify({option_id:"b",text:""}),t+18003,randomUUID(),null,"timing","ask_user");
    add(a,"assistant","请自行在手机上设置。",t+18004);
    const state=await post({action:"scan"});
    const exam=state.goals.find(g=>g.route==="/chat/"+a+"?message="+cue);
    assert(exam&&exam.title.includes("计算机网络"),JSON.stringify(state.goals.map(g=>[g.title,g.evidence])));
    assert(!state.goals.some(g=>g.route?.includes(c)));
    assert(state.goals.some(g=>g.title.includes("课程设计")&&g.id!==exam.id));
    const opened=await post({action:"chat",id:exam.id});
    const thread=opened.goals.find(g=>g.id===exam.id).conversation_id;
    const msg=(await api("GET","conversations/"+thread)).messages.at(-1);
    assert(msg.content.includes(original)&&msg.content.includes("时间不确定")&&!msg.content.includes("确认人"),msg.content);
    assert.equal(db.prepare("SELECT subject_id FROM proactive_message_sources WHERE post_id=?").get(msg.id).subject_id,subject);
    report.steps.push("相同短句分属两段对话，第三段没有上文，不生成跟进。新提醒关联到原话和用户的时间答复。");
    const answer=await ask(thread,"auto",question);
    assert(!records.length&&answer.text.includes(original)&&!answer.text.includes("课程设计"),answer.text);
    await answer.view.screenshot({path:join(output,"answer.png"),animations:"disabled"});
    const jump=answer.view.getByRole("link",{name:"查看原话"});
    await jump.click();
    await main.waitForURL(url=>url.pathname==="/chat/"+a&&url.searchParams.get("message")===subject||url.hash.includes("/chat/"+a+"?message="+subject));
    await main.locator('article[data-message-id="'+subject+'"]').waitFor();
    report.steps.push("从主动跟进输入框追问，不经模型返回原句。点击查看原话回到源消息。");
    const local=await ask(a,"work",question);
    assert(local.text.includes(original)&&!records.length,local.text);
    const next=await ask(thread,"work","那现在我该怎么安排复习？");
    assert(next.text.includes("受控模型"));
    assert(records.some(x=>x.stream&&x.subject&&!x.other&&!x.oldGuess&&!x.secret),JSON.stringify(records));
    report.steps.push("原对话的追问与工作模式继续复习都能定位同一主题，模型未收到其他会话的材料。");
    // A pre-upgrade post, on the same thread, with a previous incorrect reply.
    const saved=status();
    const old={...exam,id:randomUUID(),route:"/chat/"+a,title:"待核对 · "+anchor,
      fingerprint:digest(anchor+":"+cue),review:"请核对交付内容和确认人",conversation_id:thread,
      status:"reviewed",joined:true};
    saved.goals.push(old);
    saved.daily.plan.upcoming.push({id:randomUUID(),title:"计算机网络考试",minutes:0,split:false,urgent:false,source:"手动添加",
      date:"2026-12-30",deadline:"2026-12-30"});
    const postId="proactive-message-"+digest(JSON.stringify([thread,old.id,old.fingerprint,old.review]));
    const at=Date.now()-30;
    db.exec("BEGIN IMMEDIATE");
    try{
      store(saved);
      add(thread,"assistant","刚才又想起你提过的「记到待办事项去」。请核对交付内容和确认人。",at,postId);
      add(thread,"user",question,at+1);
      add(thread,"assistant","我只看到一句话。",at+2);
      db.exec("COMMIT");
    }catch(e){db.exec("ROLLBACK");throw e;}
    const before=records.length;
    const legacy=await ask(thread,"work",question);
    assert(legacy.text.includes("计算机网络考试")&&legacy.text.includes("2026-12-30")&&legacy.text.includes("时间不确定")&&!legacy.text.includes("12月23日")&&!legacy.text.includes("确认人"),legacy.text);
    assert.equal(records.length,before);
    await legacy.view.screenshot({path:join(output,"legacy.png"),animations:"disabled"});
    const after=await post({action:"scan"});
    assert(!after.goals.some(g=>g.title.includes("计算机网络")&&g.id!==exam.id));
    const plans=[...after.daily.plan.items,...after.daily.plan.upcoming].filter(item=>item.title==="计算机网络考试");
    assert.equal(plans.length,1);
    assert.equal(plans[0].deadline,"2026-12-30");
    assert.equal(plans[0].id,saved.daily.plan.upcoming.at(-1).id);
    report.steps.push("旧提醒重新定位到原消息，优先展示现有待办日期，不引用助手曾猜错的日期，也没有新建重复待办。");
    const ambiguous=await ask(thread,"auto","> "+anchor+"\n\n这条记录的上文是什么？");
    assert(ambiguous.text.includes("有多条跟进")&&!ambiguous.text.includes("计算机网络"),ambiguous.text);
    const scoped=await ask(thread,"work","> "+original+"\n\n这条记录的上文是什么？");
    assert(scoped.text.includes(original)&&!scoped.text.includes("旧提醒")&&!scoped.text.includes("课程设计"),scoped.text);
    assert.equal(records.length,before);
    report.steps.push("同一句在多个提醒里出现时先澄清。引用具体原句后能回到较早的跟进。");
    await post({action:"configure",settings:{...after.settings,sources:["files"]}});
    const disabled=await ask(thread,"auto",question);
    assert(disabled.text.includes("无法核实")&&!disabled.text.includes("计算机网络"),disabled.text);
    await post({action:"configure",settings:after.settings});
    assert.equal(records.length,before);
    report.steps.push("关闭对话来源后不再读取原话。");
    db.prepare("DELETE FROM messages WHERE id=?").run(subject);
    const missing=await ask(thread,"auto","这条提醒的上文是什么？");
    assert(missing.text.includes("无法核实")&&!missing.text.includes("计算机网络"),missing.text);
    assert.equal(records.length,before);
    report.steps.push("删除原文后不补猜、不串到另一段相同短句的对话。");
  }catch(e){await main.screenshot({path:join(output,"error.png")}).catch(()=>{});throw e;}
  finally{db.close();service.closeAllConnections();service.close();}
}
