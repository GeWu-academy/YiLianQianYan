import {userInfo} from "node:os";
// Private profile, no automatic real provider selection. An explicit, bounded
// test transport reads one synthetic ChatCompletion from stdin and emits SSE.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";

async function invokeProvider(body){
  const child=spawn(process.env.YILIAN_LESSON_PROVIDER,[],{stdio:["pipe","pipe","ignore"],windowsHide:true,timeout:190000});
  const chunks=[];
  child.stdout.on("data",d=>chunks.push(d));
  const exit=once(child,"close");
  child.stdin.end(JSON.stringify(body));
  const [code]=await exit;
  if(code)throw Error("provider transport "+code);
  return Buffer.concat(chunks).toString("utf8");
}

export async function exerciseLessons({main,invoke,port,report,output,until,workspace}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  assert(process.argv.includes("--lesson-fixture")||process.env.YILIAN_LESSON_PROVIDER);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,body)=>{
    const r=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",
      headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(220000)});
    if(!r.ok)throw Error(path+" HTTP "+r.status);
    if(!r.headers.get("content-type")?.includes("text/event-stream"))return r.json();
    return (await r.text()).split("\n").filter(l=>l.startsWith("data:")).map(l=>JSON.parse(l.slice(5)));
  };
  const before=process.argv.includes("--lesson-before");
  const rows=report.lessons=[];
  const save=()=>writeFile(join(output,"lessons.json"),JSON.stringify(rows,null,2));
  let current;
  const fixture=process.argv.includes("--lesson-fixture");
  const relay=createServer(async(req,res)=>{
    try{
      assert.equal(req.method,"POST");
      const chunks=[];for await(const c of req)chunks.push(c);
      const body=JSON.parse(Buffer.concat(chunks));
      const trace={tools:(body.tools??[]).map(t=>t.function.name),depth:body.thinking?.type};
      current.requests.push(trace);
      assert(body.model==="deepseek-chat");
      if(!body.stream){
        // An optional semantic classifier never receives a tool definition.
        // Keep these distinct from the actual streaming answer and its charges.
        trace.classifier=true;
        if(fixture){
          res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({choices:[{message:{role:"assistant",content:"{}"}}]}));
        }else{
          trace.notForwarded=true;
          res.writeHead(503).end();
        }
        return;
      }
      assert(current.requests.filter(r=>!r.classifier).length<=(before||process.argv.includes("--single-request")?1:2));
      const scrub=s=>s.split(workspace).join("示例工作区").replace(/[a-z]:[\\/][^\r\n]*?yilian-widget-release-[^ \r\n]*/gi,"示例工作区");
      for(const message of body.messages){
        if(typeof message.content==="string")message.content=scrub(message.content);
      }
      assert(!JSON.stringify(body).includes(userInfo().username));
      assert(trace.tools.every(n=>["ask_user","create_document"].includes(n)),"unexpected tools");
      trace.historyHTML=body.messages.some(m=>String(m.content).includes("</html>"));
      trace.valuesReceived=body.messages.some(m=>String(m.content).includes("current_values")&&String(m.content).includes("=60"));
      trace.sourcePage=body.messages.some(m=>String(m.content).includes("本轮选中的交互页面"));
      trace.instructions=body.messages.some(m=>String(m.content).includes("离线互动讲解"));
      await save();
      let raw;
      const replay=process.env.YILIAN_LESSON_REPLAY;
      const repeatPages=process.argv.includes("--repeat-pages");
      const reuse=replay&&["original","adjust",...(repeatPages?["revision"]:[])].includes(current.kind);
      if(fixture||reuse){
        let page=current.kind==="explain"||current.kind==="text"?null:{
          title:"学习示例 "+current.kind,format:"html",summary:"示例页面，可调节成绩。",
          content:'<!doctype html><html lang="zh-CN"><body><h1>第5个样本</h1><input type="range" min="40" max="100" step="1" value="90" aria-label="第5个样本成绩" oninput="this.nextElementSibling.textContent=this.value"><output>90</output></body></html>'};
        if(reuse){
          page=JSON.parse(await readFile(join(replay,(repeatPages?current.mode:"auto")+"-"+current.kind+".call.json"),"utf8"));
          trace.replay=true;
        }
        const delta=page?{tool_calls:[{index:0,id:"lesson-"+current.mode+"-"+current.kind,type:"function",function:{name:"create_document",arguments:JSON.stringify(page)}}]}:{content:current.kind==="text"?"矩阵运算讲义\n一、基本概念\n矩阵：由 $m$ 行 $n$ 列组成。\n二、矩阵乘法\n公式如下。\n$$C_{ij}=\\sum_{k=1}^{n}a_{ik}b_{kj}$$\n三、例题\n\\[\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}\\]":"第 5 个成绩为 60 时，4 小时的预测值从 80 变为 68。"};
        raw="data: "+JSON.stringify({model:"controlled",choices:[{index:0,delta,finish_reason:page?"tool_calls":"stop"}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+"\n\ndata: [DONE]\n\n";
      }else{
        body.max_tokens=Math.min(body.max_tokens||16000,current.kind==="original"?16000:current.kind==="text"||current.kind==="explain"?1800:10000);
        if(!before&&current.kind==="original")assert.equal(trace.depth,"disabled");
        if(repeatPages)assert.equal(current.kind,"explain");
        raw=await invokeProvider(body);
      }
      const calls=new Map();
      for(const l of raw.split("\n")){
        if(!l.startsWith("data:")||l.includes("[DONE]"))continue;
        const obj=JSON.parse(l.slice(5));
        trace.model=obj.model;
        const choice=obj.choices?.[0];
        if(choice?.finish_reason)trace.finish=choice.finish_reason;
        trace.textChars=(trace.textChars??0)+(choice?.delta?.content??"").length;
        trace.reasoningChars=(trace.reasoningChars??0)+(choice?.delta?.reasoning_content??"").length;
        if(obj.usage)trace.usage={prompt:obj.usage.prompt_tokens,completion:obj.usage.completion_tokens};
        for(const part of obj.choices?.[0]?.delta?.tool_calls??[]){
          const f=calls.get(part.index)??{name:"",args:""};
          f.name+=part.function?.name??"";f.args+=part.function?.arguments??"";calls.set(part.index,f);
        }
      }
      trace.calls=Array.from(calls.values()).map(f=>f.name);
      if(calls.size===1){
        // Retain only the generated public artifact arguments so an interrupted
        // UI test can repeat its earlier turns without new provider traffic.
        const f=Array.from(calls.values())[0];
        if(f.name==="create_document"&&JSON.parse(f.args).format==="html")
          await writeFile(join(output,current.mode+"-"+current.kind+".call.json"),f.args);
      }
      for(const f of calls.values()){
        assert.equal(f.name,"create_document");
        assert.equal(JSON.parse(f.args).format,"html");
      }
      await save();
      res.writeHead(200,{"Content-Type":"text/event-stream"});res.end(raw);
    }catch(e){
      current.transportError=String(e).slice(0,150);await save();res.writeHead(502).end();
    }
  });
  relay.listen(0,"127.0.0.1");await once(relay,"listening");
  const send=async(id,mode,kind,message,depth="standard")=>{
    current={mode,kind,requests:[]};rows.push(current);
    const events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,thinking_mode:depth,automatic_thinking:!process.argv.includes("--normal"),message});
    const pending=(await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id);
    if(pending){
      assert.equal(pending.tool_name,"create_document");
      assert(!before);
      events.push(...await api("POST","approvals/"+pending.approval_id+"/approve",{conversation_id:id}));
      current.approved=true;
    }
    const route=events.find(e=>e.type==="interaction_route");
    current.tools=route?.available_tools;current.workflow=route?.workflow_id;
    current.calls=events.filter(e=>e.type==="tool_end").map(e=>[e.tool_name,e.status]);
    current.events=events.filter(e=>["user_input_required","approval_required","verification"].includes(e.type)).map(e=>[e.type,e.tool_name,e.verification_success]);
    current.error=events.find(e=>e.type==="error")?.error?.slice(0,120);
    current.answer=events.findLast(e=>e.type==="done")?.result;
    const outputs=(await api("GET","conversations/"+id+"/outputs")).outputs.filter(o=>o.kind==="interactive_page");
    current.pages=outputs.length;
    await save();
    if(!before)assert(!current.error&&!current.transportError&&current.answer?.trim(),kind+" did not complete");
    return outputs;
  };
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"deepseek",name:"deepseek-chat",base_url:"http://127.0.0.1:"+relay.address().port+"/v1",temperature:0,
      api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:16000,invoke_timeout_ms:190000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    const openPage=async(id,pages,known)=>{
      const page=pages.find(p=>!known.includes(p.resource_id));
      assert(page?.resource_id);
      known.push(page.resource_id);
      const file=await fetch("http://127.0.0.1:"+port+"/api/resources/"+encodeURIComponent(page.resource_id)+"/content",
          {headers:{"X-Yilian-Control-Session":token},redirect:"error"});
      assert(file.ok);
      const html=await file.text();
      const name=current.mode+"-"+current.kind;
      current.size=Buffer.byteLength(html);
      current.resource=page.resource_id;
      await writeFile(join(output,name+".html"),html);
      await save();
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);
      await main.reload({waitUntil:"domcontentloaded"});
      const viewer=main.locator("section.answer-page").nth(known.length-1);
      await viewer.scrollIntoViewIfNeeded({timeout:12000});
      await viewer.locator("iframe").waitFor({timeout:15000});
      current.sandbox=await viewer.locator("iframe").getAttribute("sandbox");
      assert.equal(current.sandbox,"allow-scripts");
      await viewer.frameLocator("iframe").locator("body").waitFor();
      current.displayed=true;
      await viewer.screenshot({path:join(output,name+"-chat.png"),animations:"disabled"});
      await save();
      return viewer;
    };
    for(const mode of (process.argv.includes("--work-only")?["work"]:process.argv.includes("--auto-only")?["auto"]:["work","auto"])){
      const {id}=await api("POST","conversations",{title:"回归互动讲解 "+mode});
      const originalPrompt="机器学习有哪些回归，详细的讲解下呢";
      let pages;
      if(process.argv.includes("--from-composer")){
        current={mode,kind:"original",requests:[]};rows.push(current);
        await api("PUT","conversations/"+id+"/mode",{mode});
        await invoke(main,"desktop_window_open",{route:"/chat/"+id});
        await main.waitForURL("**/chat/"+id);
        await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
        const input=main.locator(".composer-card textarea").last();
        await input.fill(originalPrompt);
        await main.waitForTimeout(400);
        const posted=main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat");
        const [sent]=await Promise.all([posted,input.press("Enter")]);
        const body=sent.postDataJSON();
        current.sentFromComposer=body.message===originalPrompt&&body.workspace_mode===mode;
        current.automatic=body.automatic_thinking;
        current.suggested=body.thinking_mode;
        await save();
        const deadline=Date.now()+210000;
        while(Date.now()<deadline){
          const c=await api("GET","conversations/"+id);
          if(c.messages.some(m=>m.role==="user"&&m.content===originalPrompt)){
            if(["failed","waiting_input","waiting_approval"].includes(c.run_status))throw Error("unexpected state "+c.run_status);
            if(c.run_status==="completed"){
              current.answer=c.messages.filter(m=>m.role==="assistant").at(-1)?.content;
              current.calls=c.messages.filter(m=>m.role==="tool").map(m=>[m.tool_name,JSON.parse(m.content).verified]);
              break;
            }
          }
          await main.waitForTimeout(400);
        }
        pages=(await api("GET","conversations/"+id+"/outputs")).outputs.filter(o=>o.kind==="interactive_page");
        current.pages=pages.length;
        current.tools=current.requests.find(r=>!r.classifier)?.tools;
        await save();
        assert(current.sentFromComposer&&current.automatic&&current.answer);
      }else pages=await send(id,mode,"original",originalPrompt,process.argv.includes("--normal")?"standard":"thinking");
      if(before)continue;
      assert.equal(pages.length,1);
      const known=[];
      await openPage(id,pages,known);
      if(process.argv.includes("--first-only"))continue;
      pages=await send(id,mode,"adjust","把刚才的例子换成五组数据：复习时长分别为 1、2、3、4、5 小时，成绩是 50、60、70、80、90。只演示一元线性回归，用最小二乘自动拟合，增加一个控制第 5 个样本分数的滑块，范围 40 到 100，步长 1，初值 90，标清当前分数和 4 小时预测值，给出散点图与拟合线。");
      assert.equal(pages.length,2);
      const active=await openPage(id,pages,known);
      const frame=active.frameLocator("iframe");
      const range=frame.locator('input[type="range"]').first();
      await range.waitFor();
      assert.equal(await range.inputValue(),"90");
      const text=()=>frame.locator("body").innerText();
      const original=await text();
      await range.focus();
      await range.press("Home");
      for(let i=0;i<20;i++)await range.press("ArrowRight");
      assert.equal(await range.inputValue(),"60");
      await active.getByRole("button",{name:"收起网页",exact:true}).click();
      await active.getByRole("button",{name:"展开网页",exact:true}).click();
      await main.waitForTimeout(350);
      current.adjusted=await range.inputValue();
      const adjusted=await text();
      current.before80=/\b80(\.0+)?\b/.test(original);
      current.after68=/\b68(\.0+)?\b/.test(adjusted);
      current.changed=adjusted!==original;
      await active.screenshot({path:join(output,mode+"-changed.png"),animations:"disabled"});
      await active.getByRole("button",{name:"追问此页",exact:true}).click();
      const quote=main.getByRole("group",{name:"已引用的内容"});
      await quote.waitFor();
      const shown=await quote.innerText();
      current.quoted=shown.includes("=60");
      const label=shown.split("当前演示值：").at(-1)?.split("；").find(s=>s.includes("=60"))?.trim();
      await save();
      assert(current.quoted&&label&&current.adjusted==="60");
      const question="只用文字解释，我刚刚把滑块调到了几分？此时 4 小时的预测值相较原来为什么变了？请用原数据算出改动前后的两个结果。";
      current={mode,kind:"explain",requests:[]};rows.push(current);
      const input=main.locator(".composer-card textarea").last();
      await input.fill(question);
      const post=main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat");
      const [request]=await Promise.all([post,input.press("Enter")]);
      const posted=request.postDataJSON();
      current.quotedByUser=posted.message.includes("[页面引用："+known[1]+"]")&&posted.message.includes("=60");
      assert(current.quotedByUser&&posted.workspace_mode===mode);
      const deadline=Date.now()+210000;
      while(Date.now()<deadline){
        const conversation=await api("GET","conversations/"+id);
        if(conversation.messages.some(m=>m.role==="user"&&m.content===posted.message)){
          if(["failed","waiting_input","waiting_approval"].includes(conversation.run_status))throw Error("unexpected answer state "+conversation.run_status);
          if(conversation.run_status==="completed"){
            current.answer=conversation.messages.filter(m=>m.role==="assistant").at(-1)?.content;
            break;
          }
        }
        await main.waitForTimeout(400);
      }
      pages=(await api("GET","conversations/"+id+"/outputs")).outputs.filter(o=>o.kind==="interactive_page");
      current.pages=pages.length;
      assert(current.answer?.trim());
      current.tools=current.requests.find(r=>!r.classifier)?.tools;
      assert.deepEqual(current.tools,[]);
      current.numbers=["60","80","68"].every(n=>current.answer.includes(n));
      await save();
      assert.equal(pages.length,2);
      assert(current.requests.some(r=>r.valuesReceived));
      pages=await send(id,mode,"revision","给这个页面再加一个重置按钮和实时 MAE 误差显示，保留五组数据、公式、散点图和原来的滑块。重置时恢复第 5 个样本为 90。");
      assert.equal(pages.length,3);
      await openPage(id,pages,known);
      current.oldVersions=known.every(k=>pages.some(p=>p.resource_id===k));
      await save();
      assert(current.oldVersions&&current.requests.some(r=>r.sourcePage));
      if(process.argv.includes("--check-brief")){
        pages=await send(id,mode,"text","换个话题，只用一句话讲讲圆的面积，不要制作页面。");
        assert.equal(pages.length,3);
        assert(!current.requests.some(r=>r.sourcePage));
        if(fixture){
          await main.reload({waitUntil:"domcontentloaded"});
          const reply=main.locator(".conversation-message-assistant").last();
          await reply.locator(".katex-display").nth(1).waitFor({timeout:18000});
          assert.equal(await reply.locator("h2").count(),3);
          assert.equal(await reply.locator(".katex .mtable").count(),1);
          await main.evaluate(()=>document.fonts.ready);
          current.typeset=await reply.locator(".katex-display").count();
          await reply.screenshot({path:join(output,mode+"-math.png"),animations:"disabled"});
          await save();
        }
      }
    }
    report.steps.push(fixture?"受控模型，验证页面与追问，不作为真实推理成绩。":process.argv.includes("--repeat-pages")?"重放实际生成的三个页面，模型重新回答数值追问。":"使用隔离对话与授权的真实模型测试。");
  }finally{relay.closeAllConnections();relay.close();}
}
