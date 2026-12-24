import {userInfo} from "node:os";
// Run via desktop-widget-release.mjs --multi-annotations. All data is synthetic.
// Only an explicit --deepseek-annotations flag and the local capped QA relay permit billing.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {asReply,invokeModel} from "./annotation-context.mjs";

const material="复习材料\n\n注水实验的三个记录项是 k、时长和容量。\n\n统计课的术语是窗口。\n\n网络课也有一个术语叫窗口。\n\n另有个人草稿。";
const draft="私有草稿紫罗兰";
const outsider="其他会话黄栌";
const fixtures={
  auto:{rate:3,time:8,cap:20,days:7,frames:4},
  work:{rate:5,time:7,cap:30,days:9,frames:6}
};
function makeNotes({rate,time,cap,days,frames}){
  return [
    ["k","注水速率恒定，每分钟 "+rate+" 升。"],
    ["时长","水泵连续工作 "+time+" 分钟。"],
    ["容量","水箱最初为空，最大容量是 "+cap+" 升，多余的水会溢出。"],
    ["窗口","降雨统计使用最近 "+days+" 天的移动平均。"],
    ["窗口","网络协议允许最多 "+frames+" 帧尚未确认。"]
  ];
}
export async function exerciseMultiAnnotations({main,invoke,port,report,output,workspace}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const paid=process.argv.includes("--deepseek-annotations");
  if(paid)assert(process.env.YILIAN_NOTE_PROVIDER);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const r=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",signal:AbortSignal.timeout(100000),
      headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},body:value===undefined?undefined:JSON.stringify(value)});
    assert(r.ok,method+" "+path+" "+r.status);
    return r.headers.get("content-type")?.includes("event-stream")?r.text():r.json();
  };
  const file=join(output,"multi.json");
  const saved=process.argv.includes("--resume")?JSON.parse(await readFile(file,"utf8")):[];
  const rows=report.annotationChecks=[];
  const save=()=>writeFile(file,JSON.stringify(rows,null,2));
  let stage,mode,notes;
  const relay=createServer(async(req,res)=>{
    try{
      const pieces=[];for await(const c of req)pieces.push(c);
      const body=JSON.parse(Buffer.concat(pieces));
      const end=raw=>res.writeHead(200,{"Content-Type":body.stream?"text/event-stream":"application/json"}).end(raw);
      if(!body.stream)return end(asReply("{}",false));
      if(stage==="seed")return end(asReply(material,true));
      const row=stage;
      assert(row&&!row.received);
      row.received=true;
      assert.equal(body.model,"deepseek-chat");
      assert.equal(body.messages.filter(m=>m.role==="user").at(-1).content,row.question);
      const context=body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
      row.tools=body.tools?.map(t=>t.function.name)??[];
      row.injected=notes.map(([,text],i)=>[i,context.indexOf(text)]).filter(([,pos])=>pos>=0).sort((a,b)=>a[1]-b[1]).map(([i])=>i);
      row.scope=context.split("\n").filter(s=>/本对话有 \d+ 条有效同步注释|查询范围之外还有|^选段 "/.test(s));
      row.total=Number(context.match(/本对话有 (\d+) 条有效同步注释/)?.[1]);
      row.privateLeak=context.includes(draft)||context.includes(outsider);
      row.earlierBodyPresent=JSON.stringify(body.messages).includes(notes[0][1]);
      await save();
      assert.deepEqual(row.tools,[]);
      assert(!row.privateLeak);
      assert.deepEqual(row.injected,row.expected,row.kind+" scope");
      assert.equal(row.total,row.expectedTotal,row.kind+" total");
      if(row.expectedTotal<5)assert(!row.earlierBodyPresent);
      assert(!JSON.stringify(body).includes(draft));
      if(row.kind==="withdraw")assert(row.scope.some(s=>s.includes("已停止同步")));
      if(row.kind==="unknown")assert(row.scope.some(s=>s.includes("未找到匹配"))&&!row.scope.some(s=>s.includes("已停止同步")));
      if(row.kind==="partial")assert(row.scope.some(s=>s.includes("已停止同步")));
      const previous=saved.find(x=>x.mode===mode&&x.kind===row.kind&&x.live&&x.answer);
      if(previous){
        assert.deepEqual(previous.scope,row.scope);
        assert.equal(previous.question,row.question);
        Object.assign(row,{model:previous.model,answer:previous.answer,replayed:true,usage:previous.usage});
        await save();return end(asReply(previous.answer,true));
      }
      for(const m of body.messages)if(typeof m.content==="string")m.content=m.content.split(workspace).join("示例工作区").replace(/[a-z]:[\\/][^\r\n]*?yilian-widget-release-[^ \r\n]*/gi,"示例工作区");
      assert(!JSON.stringify(body).includes(userInfo().username));
      body.max_tokens=Math.min(body.max_tokens||1100,1100);
      const raw=row.live?await invokeModel(body):asReply("检查完成。",true);
      const parts=raw.split("\n").filter(s=>s.startsWith("data:")&&!s.includes("[DONE]")).map(s=>JSON.parse(s.slice(5)));
      assert(!parts.some(p=>p.choices?.some(c=>c.delta?.tool_calls?.length)));
      row.model=parts[0].model;
      row.answer=parts.map(p=>p.choices?.[0]?.delta?.content??"").join("");
      const usage=parts.findLast(p=>p.usage)?.usage;
      if(usage)row.usage={input:usage.prompt_tokens,output:usage.completion_tokens};
      if(row.live)assert(row.model.startsWith("deepseek")&&row.answer.trim());
      await save();end(raw);
    }catch(e){
      report.relayError=String(e).slice(0,400);
      res.writeHead(502).end();
    }
  });
  try{
    relay.listen(0,"127.0.0.1");await once(relay,"listening");
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"deepseek",name:"deepseek-chat",base_url:"http://127.0.0.1:"+relay.address().port+"/v1",temperature:0,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:1600,invoke_timeout_ms:95000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    for(mode of ["auto","work"]){
      notes=makeNotes(fixtures[mode]);
      const seed=async title=>{
        stage="seed";
        const {id}=await api("POST","conversations",{title});
        const path="conversations/"+id;
        await api("PUT",path+"/mode",{mode});
        await api("POST","chat",{conversation_id:id,workspace_mode:mode,message:"给我一段复习材料，只要文字。"});
        const source=(await api("GET",path)).messages.find(m=>m.role==="assistant"&&m.content.includes("注水实验"));
        const add=async(quote,body,sync_memory=true,last=false)=>{
          const start=last?source.content.lastIndexOf(quote):source.content.indexOf(quote);
          assert(start>=0);
          return api("POST",path+"/annotations",{message_id:source.id,quote,body,start,end:start+quote.length,sync_memory,origin:"user"});
        };
        return {id,add,path};
      };
      const other=await seed("独立材料");
      await other.add("k",outsider);
      const {id,add,path}=await seed("多条注释 · "+mode);
      const linked=[];
      for(let i=0;i<notes.length;i++)linked.push(await add(...notes[i],true,i===4));
      await add("个人草稿",draft,false);
      const list=()=>api("GET",path+"/annotations");
      const unsync=async i=>{
        const note=linked[i];
        const updated=await api("PUT",path+"/annotations/"+note.id,{expected_revision:note.revision,sync_memory:false,body:note.body,origin:"user"});
        assert(!updated.sync_memory);
      };
      const checkCount=async n=>{
        const all=await list();
        assert.equal(all.length,6);assert.equal(all.filter(a=>a.sync_memory).length,n);
      };
      await checkCount(5);
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);await main.reload({waitUntil:"domcontentloaded"});
      await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
      await main.locator(".message-annotations").first().waitFor();
      await main.waitForTimeout(550);
      const show=async (kind,messageId)=>{
        const reply=main.locator('article[data-message-id="'+messageId+'"] .conversation-message-assistant .conversation-markdown').first();
        await reply.waitFor({state:"visible",timeout:13000});
        await main.waitForTimeout(550);
        await reply.scrollIntoViewIfNeeded();
        await reply.screenshot({path:join(output,mode+"-"+kind+".png"),animations:"disabled"});
      };
      const ask=async(kind,question,expected,total,real=true)=>{
        const row=stage={mode,kind,question,expected,expectedTotal:total,live:paid&&real};
        rows.push(row);
        const field=main.locator(".composer-card textarea").last();
        await field.fill(question);
        await main.waitForTimeout(280);
        await main.locator('.composer-card button[aria-label="发送消息"]:enabled').waitFor();
        assert.equal(await field.inputValue(),question);
        const [r]=await Promise.all([main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat"),field.press("Enter")]);
        assert.equal(r.postDataJSON().workspace_mode,mode);
        const end=Date.now()+98000;
        while(Date.now()<end){
          const state=await api("GET",path);
          if(state.messages.some(m=>m.role==="user"&&m.content===question)&&state.run_status==="completed"){
            row.displayed=state.messages.filter(m=>m.role==="assistant").at(-1)?.content?.trim()===row.answer?.trim();
            await save();
            assert(row.displayed&&row.received,kind+" real reply");
            if(row.live)await show(kind,state.messages.filter(m=>m.role==="assistant").at(-1).id);
            return;
          }
          if(["failed","waiting_input","waiting_approval"].includes(state.run_status))throw Error(kind+" "+state.run_status);
          await main.waitForTimeout(230);
        }
        throw Error("timeout "+kind);
      };
      await ask("pair","结合「k」和「时长」的注释，按这两个条件算累计注水量，列出算式和单位。",[0,1],5);
      await ask("follow","那如果把时间改成 6 分钟呢？按刚才的速率再算一次。",[0,1],5);
      if(!paid)await ask("ordinal","那第二条呢？",[1],5,false);
      await ask("combine","综合「容量」、「k」和「时长」这三条注释，按原记录算最后存了多少升水，溢出了多少升？",[2,0,1],5);
      await ask("same","「窗口」的注释有几条？分别是什么场景和数值？",[4,3],5);
      if(mode==="auto"){
        await unsync(0);
      }else{
        const mid=linked[0].memory_id;
        const g=await api("GET","memories/"+mid+"/governance");
        await api("POST","memories/"+mid+"/withdraw",{expected_revision:g.revision,reason:"撤回过时的实验速率"});
      }
      await checkCount(4);
      await main.reload({waitUntil:"domcontentloaded"});
      await main.locator(".message-annotations").first().waitFor();
      await main.waitForTimeout(550);
      await ask("withdraw","现在「k」的注释还在同步吗？只看当前有效的同步注释，没有就说没有，不要从旧答复里猜。",[],4);
      await ask("partial","结合「k」「时长」「容量」三条注释，现在还能算出总注水量吗？哪些条件仍然有效，哪项缺失？",[1,2],4);
      await ask("all","本对话目前共有几条有效同步注释？按选段逐一列出要点。",[4,3,2,1],4);
      await ask("unknown","「初温」的注释还在同步吗？",[],4,false);
      await checkCount(4);
      for(const i of [1,2,3,4])await unsync(i);
      await checkCount(0);
      await ask("empty","现在本对话还有哪些有效同步注释？",[],0,false);
      report.steps.push(mode+" 多条关联、同名选段、局部撤回、混合命中、列表与空集合已核对。");
    }
  }catch(e){await main.screenshot({path:join(output,"test-error.png")}).catch(()=>{});throw e;}finally{
    await save();relay.closeAllConnections();relay.close();
  }
}
