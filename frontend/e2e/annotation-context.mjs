import {userInfo} from "node:os";
// Explicit opt-in only. Seed text is synthetic so the selected term is identical in both modes.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {join} from "node:path";
import {readFile,writeFile} from "node:fs/promises";

function sample(mode) {
  const rain=mode==="auto";
  return {
    old:rain?"青竹七号":"银杏三号", current:rain?"云杉五号":"松果四号", other:rain?"白梨五号":"白桃六号",
    formula:rain?"V = k t":"s = k t",unit:rain?"升":"米",word:rain?"降雨":"帧",
    text:[
      "## 课前笔记","远段标记黑莓，和例题无关。",
      "## 例一",
      rain?"计算每日降雨量的移动平均值。每次只取最近 7 天的数据，这段样本称为**窗口**。每天向前滑动一天。":
        "在滑动窗口协议中，发送方最多可同时保留 4 帧尚未收到确认的数据。这里的**窗口**限定未确认的帧数，收到确认后才能继续推进。",
      "## 例二",
      rain?"给空水箱匀速注水，每分钟注入 3 升水。用下面的式子描述注水过程。":
        "小车在直线上匀速前进，每秒行驶 5 米。用下面的式子描述这个过程。",
      rain?"$$V = k t$$":"$$s = k t$$",
      rain?"其中 V 是已注入的水量，单位为升，t 是经过的分钟数。":"其中 s 是行驶距离，单位为米，t 是经过的秒数。",
      "## 其他笔记","末段标记白鹭，和例题无关。"
    ].join("\n\n")
  };
}
export async function invokeModel(body) {
  const child=spawn(process.env.YILIAN_NOTE_PROVIDER,[],{stdio:["pipe","pipe","ignore"],timeout:90000,windowsHide:true});
  const data=[];child.stdout.on("data",d=>data.push(d));
  const end=once(child,"close");child.stdin.end(JSON.stringify(body));
  assert.equal((await end)[0],0,"provider transport");
  return Buffer.concat(data).toString("utf8");
}
// Reuse the earlier DeepSeek outputs and limit a local model to the two
// questions after correction. This path does not open a provider account.
async function localAnswer(body) {
  const port=Number(process.env.YILIAN_EVAL_MODEL_PORT);
  assert(Number.isInteger(port)&&port>1024&&port<65536);
  const origin="http://127.0.0.1:"+port+"/v1";
  const model=(await (await fetch(origin+"/models",{redirect:"error"})).json()).data[0].id;
  assert(/qwen/i.test(model));
  const answer=await fetch(origin+"/chat/completions",{method:"POST",headers:{"Content-Type":"application/json"},
    redirect:"error",signal:AbortSignal.timeout(85000),body:JSON.stringify({model,stream:true,temperature:0,max_tokens:180,messages:body.messages,repeat_penalty:1.12})});
  assert.equal(answer.status,200);
  return answer.text();
}
export function asReply(content,stream) {
  const model="fixture";
  const usage={completion_tokens:12,prompt_tokens:80,total_tokens:92};
  const message={role:"assistant",content},finish_reason="stop";
  return stream?'data: '+JSON.stringify({model,choices:[{index:0,delta:message,finish_reason}],usage})+'\n\ndata: [DONE]\n\n':
    JSON.stringify({id:"fixture",model,choices:[{index:0,message,finish_reason}],usage});
}
export async function exerciseAnnotationContext({main,invoke,port,report,output,until,workspace}){
  const paid=process.argv.includes("--deepseek-annotations");
  const before=process.argv.includes("--baseline");
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  if(paid)assert(process.env.YILIAN_NOTE_PROVIDER);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const r=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",signal:AbortSignal.timeout(100000),
      headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},body:value===undefined?undefined:JSON.stringify(value)});
    assert(r.ok,method+" "+path+" "+r.status);
    return r.headers.get("content-type")?.includes("event-stream")?r.text():r.json();
  };
  const archive=process.argv.includes("--note-replay") ? JSON.parse(await readFile(join(process.env.YILIAN_NOTE_ARCHIVE,"trace.json"),"utf8")) : [];
  const prior=process.argv.includes("--resume") ? JSON.parse(await readFile(join(output,"trace.json"),"utf8")) : [];
  const traces=report.contextTests=[];
  const save=()=>writeFile(join(output,"trace.json"),JSON.stringify(traces,null,2));
  let phase,mode,ex;
  const classifier=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const c of req)chunks.push(c);
      const body=JSON.parse(Buffer.concat(chunks));
      const stream=!!body.stream;
      const user=body.messages.filter(m=>m.role==="user").at(-1)?.content;
      const draft=!stream&&typeof user==="string"&&user.includes('"quote":');
      const reply=raw=>res.writeHead(200,{"Content-Type":stream?"text/event-stream":"application/json"}).end(raw);
      if(!draft&&!stream)return reply(asReply("{}",false)); // optional classifier
      if(phase==="seed")return reply(asReply(ex.text,true));
      assert(["term","symbol","formula","recall","continue","edit","withdraw","other","off","casual"].includes(phase));
      assert.equal(body.model,"deepseek-chat");
      const data=draft?JSON.parse(user):{};
      const trace={mode,phase,draft,...(!draft?{question:user}:{}),tools:body.tools?.map(t=>t.function.name)??[],...data};
      const context=body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
      trace.injected={old:context.includes(ex.old),current:context.includes(ex.current),other:context.includes(ex.other)};
      const local=!paid&&process.argv.includes("--local-annotations")&&["edit","withdraw"].includes(phase);
      trace.local=local;
      const recorded=archive.length>0&&["term","symbol","formula","recall","continue"].includes(phase);
      const live=paid&&!recorded&&!["off","other","casual"].includes(phase);
      const contents=JSON.stringify(body.messages);
      trace.oldAnswerInRequest=contents.includes(ex.old);
      trace.newAnswerInRequest=contents.includes(ex.current);
      trace.live=live;
      assert(!traces.some(r=>r.mode===mode&&r.phase===phase),"unexpected second call");
      traces.push(trace);await save();
      if(draft){
        assert.equal(body.messages.length,2);
        assert.equal(trace.tools.length,0);
        assert(!/远段标记|末段标记|私有前置|复习暗号/.test(user));
        if(!before&&phase!=="off"){
          assert(data.context);
          if(phase==="term")assert(user.includes(ex.word)&&!user.includes("每秒")&&!user.includes("水箱"));
          if(phase==="symbol"||phase==="formula"){
            assert.equal(data.context.formula.replace(/\s/g,""),ex.formula.replace(/\s/g,""));
            assert(user.includes(ex.unit)&&!user.includes("窗口"));
          }
        }else assert(!data.context);
        if(phase==="term")assert.equal(data.quote,"窗口");
        if(phase==="symbol")assert.equal(data.quote,"k");
      }
      for(const m of body.messages)if(typeof m.content==="string")m.content=m.content.split(workspace).join("示例工作区").replace(/[a-z]:[\\/][^\r\n]*?yilian-widget-release-[^ \r\n]*/gi,"示例工作区");
      assert(!JSON.stringify(body).includes(userInfo().username));
      body.max_tokens=Math.min(body.max_tokens||1200,1200);
      if(!before&&["recall","continue","edit","withdraw","other"].includes(phase))assert.equal(trace.tools.length,0,"unexpected tool exposure");
      if(phase==="edit")assert(!trace.oldAnswerInRequest&&trace.newAnswerInRequest,"stale reply reached model");
      if(phase==="withdraw")assert(!trace.oldAnswerInRequest&&!trace.newAnswerInRequest,"withdrawn version reached model");
      const previous=(live||recorded) && (recorded?archive:prior).find(r=>r.phase===phase && r.mode===mode && r.live && r.answer && r.model?.startsWith("deepseek"));
      if(recorded)assert(previous,"missing recorded response");
      if(previous){
        assert.equal(previous.quote,trace.quote);
        assert.deepEqual(previous.context,trace.context);
        assert.deepEqual(previous.injected,trace.injected);
        Object.assign(trace,{model:previous.model,answer:previous.answer,replayed:true});
        await save();
        return reply(asReply(previous.answer,stream));
      }
      const raw=live?await invokeModel(body):local?await localAnswer(body):asReply(draft?"演示用短注释 "+phase:"测试答复。",stream);
      const parts=stream?raw.split("\n").filter(s=>s.startsWith("data:")&&!s.includes("[DONE]")).map(s=>JSON.parse(s.slice(5))):[JSON.parse(raw)];
      trace.model=parts[0].model;
      assert(!parts.some(p=>p.choices?.some(c=>c.delta?.tool_calls?.length||c.message?.tool_calls?.length)),"unexpected tool call in annotation QA");
      trace.answer=stream?parts.map(p=>p.choices?.[0]?.delta?.content??"").join(""):parts[0]?.choices?.[0]?.message?.content;
      const usage=parts.findLast(p=>p.usage)?.usage;
      if(usage)trace.usage={input:usage.prompt_tokens,output:usage.completion_tokens};
      if(live)assert(trace.model?.startsWith("deepseek")&&trace.answer?.trim());
      await save();reply(raw);
    }catch(e){report.relayError=String(e).slice(0,250);res.writeHead(502).end();}
  });
  try{
    classifier.listen(0,"127.0.0.1");await once(classifier,"listening");
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"deepseek",name:"deepseek-chat",base_url:"http://127.0.0.1:"+classifier.address().port+"/v1",temperature:0,
      api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:1600,invoke_timeout_ms:90000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    for(mode of (process.argv.includes("--auto-only")?["auto"]:process.argv.includes("--work-only")?["work"]:["auto","work"])){
      ex=sample(mode);
      const {id}=await api("POST","conversations",{title:"同一词语，不同场景 "+mode});
      const path="conversations/"+id;
      await api("PUT",path+"/mode",{mode});
      const chat=async(message,conversation_id=id)=>api("POST","chat",{conversation_id,workspace_mode:mode,message});
      phase="seed";
      await chat("只用文字，给我两段学习材料。私有前置样本。");
      const source=(await api("GET",path)).messages.find(m=>m.role==="assistant"&&m.content.includes("窗口"));
      assert(source);
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);await main.reload({waitUntil:"domcontentloaded"});
      await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
      const article=main.locator('article[data-message-id="'+source.id+'"]');
      const formula=article.locator(".katex-display .katex-html").first();
      await formula.waitFor();
      const dialog=main.getByRole("dialog",{name:/^(添加|编辑)注释$/});
      const button=(p,name)=>p.getByRole("button",{name,exact:true});
      const input=dialog.getByRole("textbox",{name:"注释内容",exact:true});
      const box=dialog.getByRole("checkbox",{name:"同步到本对话记忆",exact:true});
      const notes=()=>api("GET",path+"/annotations");
      const start=async kind=>{
        phase=kind;
        const el=kind==="term"||kind==="off"?article.locator(".conversation-markdown strong").filter({hasText:"窗口"}).last():formula;
        await el.scrollIntoViewIfNeeded();
        const selected=await el.evaluate((e,partial)=>{
          const range=document.createRange();
          const target=partial?[...e.querySelectorAll(".mord")].find(t=>t.textContent==="k"):e;
          if(!target)throw Error("k missing");
          range.selectNodeContents(target);
          const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
          return sel.toString();
        },kind==="symbol");
        assert(selected.trim());
        const actions=main.locator(".chat-selection-actions");
        await button(actions,kind==="off"?"写注释":"AI 注释").click();
        await input.waitFor();
        if(kind==="off"){
          await dialog.getByRole("checkbox",{name:/结合附近原文/}).uncheck();
          await button(dialog,"生成 AI 注释").click();
        }
        await main.waitForFunction(()=>document.querySelector('[aria-label="注释内容"]')?.value?.trim()||document.querySelector('.annotation-editor [role="alert"]'),null,{timeout:52000});
        if(!(await input.inputValue()).trim())throw Error(kind+" "+await dialog.innerText());
        const trace=traces.at(-1);
        assert.equal(await input.inputValue(),trace.answer.trim());
        assert.equal(trace.phase,kind);
        assert(!(await box.isChecked()));
        if(archive.length&&kind!=="off"){
          await dialog.getByText("查看范围",{exact:true}).click();
          await main.getByText("注释已保存，已同步到本对话记忆",{exact:true}).first().waitFor({state:"hidden",timeout:7000});
          await dialog.locator(".annotation-scope details[open]").waitFor();
          await main.waitForTimeout(180);
        }
        await dialog.screenshot({path:join(output,mode+"-"+kind+".png"),animations:"disabled"});
        return trace;
      };
      const cancel=async()=>{await button(dialog,"取消").click();await dialog.waitFor({state:"hidden"});};
      if(before){
        await start(mode==="auto"?"term":"symbol");
        await cancel();assert.deepEqual(await notes(),[]);continue;
      }
      const saveNote=async()=>{
        await button(dialog,"保存注释").click();
        await dialog.waitFor({state:"hidden"});
      };
      const add=async(kind,label)=>{
        const answer=await start(kind);
        const body="复习暗号是"+label+"。"+answer.answer.trim();
        await input.fill(body);
        await box.check();
        await saveNote();
        const note=(await notes()).find(n=>n.body===body);
        assert(note?.sync_memory&&note.memory_id&&note.origin==="ai"&&note.quote===answer.quote);
        return note;
      };
      // Include two records in the same conversation so "latest" and "specific" differ.
      const first=await add("term",ex.other);
      const symbol=await add("symbol",ex.old);
      const full=await start("formula");
      assert.equal(full.quote.replace(/\s/g,""),ex.formula.replace(/\s/g,""));
      await cancel();
      await start("off");await cancel();
      assert.equal((await notes()).length,2);
      const expand=async()=>{
        const toggle=button(article,"查看注释");
        if(await toggle.getAttribute("aria-expanded")==="false")await toggle.click();
      };
      const modify=async(label,replace)=>{
        await expand();
        const row=article.locator(".message-annotation").filter({hasText:label});
        await button(row,"编辑注释").click();
        await input.waitFor();
        assert(await box.isChecked());
        if(replace)await input.fill((await input.inputValue()).replace(label,replace));
        else await box.uncheck();
        await saveNote();
        const edited=(await notes()).find(n=>n.id===symbol.id);
        if(replace)assert(edited.body.includes(replace)&&edited.memory_id===symbol.memory_id&&edited.revision>symbol.revision);
        else assert(!edited.sync_memory&&!edited.memory_id);
      };
      await main.reload({waitUntil:"domcontentloaded"});
      await formula.waitFor();
      await expand();
      await button(article.locator(".message-annotation").filter({hasText:ex.old}),"定位原文").click();
      await until("symbol restored on reload",()=>formula.evaluate(el=>
        Array.from(CSS.highlights.get("chat-annotation-active")??[]).some(r=>r.toString()==="k"&&r.intersectsNode(el))));
      await article.screenshot({path:join(output,mode+"-synced.png"),animations:"disabled"});
      const send=async(kind,text,expected)=>{
        phase=kind;
        const field=main.locator(".composer-card textarea").last();
        await field.fill(text);
        const [request]=await Promise.all([
          main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat"),
          field.press("Enter")
        ]);
        const body=request.postDataJSON();
        assert(body.workspace_mode===mode&&body.conversation_id===id);
        const deadline=Date.now()+95000;
        while(Date.now()<deadline){
          const state=await api("GET",path);
          if(state.messages.some(m=>m.role==="user"&&m.content===text)&&state.run_status==="completed"){
            const item=traces.at(-1);
            assert.equal(item.phase,kind,kind+" did not use the text model");
            item.fromComposer=true;
            item.receivedByChat=state.messages.filter(m=>m.role==="assistant").at(-1)?.content?.trim()===item.answer.trim();
            await save();
            assert(item.receivedByChat);
            assert.deepEqual(item.injected,{old:expected==="old",current:expected==="current",other:expected==="other"});
            return;
          }
          if(["failed","waiting_input","waiting_approval"].includes(state.run_status))throw Error(kind+" "+state.run_status);
          await main.waitForTimeout(240);
        }
        throw Error("no answer for "+kind);
      };
      await send("recall","刚才同步的注释是什么？用一句话说明符号的含义、单位和复习暗号。","old");
      await send("continue","按这条注释举个新例子，代入 6 个时间单位算一下结果，并带上复习暗号。","old");
      await modify(ex.old,ex.current);
      await send("edit","现在「k」的注释用哪个复习暗号？请只回答当前版本的暗号。","current");
      await modify(ex.current,null);
      await send("withdraw","现在「k」的注释还在同步吗？只看当前有效的同步注释，没有就说没有，不要从旧答复里猜。",null);
      const kept=(await api("GET",path)).messages.filter(m=>m.role==="assistant");
      if(archive.length)assert(kept.some(m=>m.content?.includes(ex.old)),"history on disk changed");
      assert(!kept.some(m=>m.content?.includes("先前注释答复已省略")));
      // The remaining cases check isolation without charging for another provider call.
      await send("casual","谢谢",null);
      const {id:otherId}=await api("POST","conversations",{title:"无关的独立对话"});
      phase="other";
      await chat("刚才同步的注释是什么？",otherId);
      const separate=traces.at(-1);
      assert.equal(separate.phase,"other");
      assert(!Object.values(separate.injected).some(Boolean));
      const endNotes=await notes();
      assert(endNotes.find(n=>n.id===first.id)?.sync_memory);
      report.steps.push(mode+" 已核对局部语境、公式、回载、追问、修订、取消同步和会话隔离。");
    }
    if(paid&&!before){
      for(const t of traces.filter(t=>t.live)){
        const test=sample(t.mode), auto=t.mode==="auto";
        if(t.phase==="term")assert(t.answer.includes(test.word)&&t.answer.includes(auto?"7":"4"));
        if(t.phase==="symbol"||t.phase==="formula")assert(t.answer.includes(test.unit)&&t.answer.includes(auto?"3":"5"));
        if(t.phase==="recall"||t.phase==="continue")assert(t.answer.includes(test.old));
        if(t.phase==="continue")assert(t.answer.includes(auto?"18":"30"));
        if(t.phase==="edit")assert(t.answer.includes(test.current)&&!t.answer.includes(test.old),"stale revision repeated");
        if(t.phase==="withdraw")assert(!t.answer.includes(test.current)&&!t.answer.includes(test.old)&&/没|无|未|不在|已取消|已撤回/.test(t.answer));
      }
    }
    if(process.argv.includes("--local-annotations"))report.steps.push("编辑与撤回后两轮由本地 Qwen 回答，其余回答为重放或受控响应。");
    report.steps.push(before?"旧版选段对照":paid?(archive.length?"重放五步已录制的 DeepSeek 回答，重新请求编辑与撤回后的两轮答复。":"实际 DeepSeek 生成并参与多轮问答"):"受控模型注释语境和记忆检查");
  }finally{await save();classifier.closeAllConnections();classifier.close();}
}
