import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export function isCafeQuestion(answer) {
  return /\b(drink|like|order|get (?:for )?you)\b/i.test(answer)
    && /^[^?!.。！？\u3400-\u9fff]+\?$/.test(answer.trim());
}

export async function runAnswerQuality({page,frontendPort,backendPort,controlToken,evidenceDir,restartBackend}) {
  const endpoint = new URL(process.env.YILIAN_LOCAL_CHAT_QA_ENDPOINT || "http://127.0.0.1:19475/v1");
  assert.ok(["localhost","127.0.0.1","[::1]"].includes(endpoint.hostname),"This synthetic evaluation uses a local model.");
  const modelName=process.env.YILIAN_LOCAL_CHAT_QA_MODEL || "yilian-local-qa";
  const modelCalls=[], scenarios=[];
  console.log("Answer quality evidence",evidenceDir);
  const tap=createServer(async(req,res)=>{
    try {
      const parts=[];for await(const c of req) parts.push(c);
      const raw=Buffer.concat(parts);const body=raw.length?JSON.parse(raw):{};
      const entry={stream:Boolean(body.stream),messages:body.messages?.length,system_chars:body.messages?.filter(m=>m.role==="system").reduce((n,m)=>n+m.content.length,0),tools:body.tools?.length||0,prompt_tokens:null,completion_tokens:null};
      if(body.messages) {
        const system = body.messages.filter(message => message.role === "system").map(message => message.content).join("\n");
        const catalog = system.match(/## Available Skills[\s\S]*?加载技能的完整指引[^\n]*/);
        entry.skill_catalog_chars = catalog?.[0].length ?? 0;
        entry.tool_names = (body.tools || []).map(tool => tool.function.name);
        entry.agent = system.match(/## (?:当前|Harness )智能体：([^\n]+)/)?.[1];
        entry.user_turns = body.messages.filter(item => item.role === "user").map(item => item.content);
        modelCalls.push(entry);
      }
      const response=await fetch(new URL(req.url,endpoint.origin),{method:req.method,headers:{"Content-Type":"application/json"},body:raw.length?raw:undefined});
      res.writeHead(response.status,{"Content-Type":response.headers.get("content-type")||"application/json"});
      let content="";const decoder=new TextDecoder();
      for await(const chunk of response.body){res.write(chunk);content+=decoder.decode(chunk,{stream:true});}
      content+=decoder.decode();
      const lines=body.stream?content.split("\n").filter(x=>x.startsWith("data:")&&!x.includes("[DONE]")).map(x=>x.slice(5)):[content];
      for (const line of lines) {try{const {usage,error,choices}=JSON.parse(line);if(choices?.[0]?.finish_reason)entry.finish_reason=choices[0].finish_reason;if(error)entry.provider_error=error.message;if(usage){entry.prompt_tokens=usage.prompt_tokens;entry.completion_tokens=usage.completion_tokens;}}catch{}}
      res.end();
    } catch(e) {if(!res.headersSent)res.writeHead(502);res.end(JSON.stringify({error:{message:"local QA service unavailable"}}));}
  });
  await new Promise(r=>tap.listen(0,"127.0.0.1",r));
  const headers={"Content-Type":"application/json","X-Yilian-Control-Session":controlToken};
  const api=async(method,path,body)=>{const r=await fetch("http://127.0.0.1:"+backendPort+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,method+" "+path+" "+r.status);return r.json();};
  const origin="http://127.0.0.1:"+frontendPort;
  const chat=page.getByRole("textbox",{name:"聊天输入",exact:true});
  try {
    await page.goto(origin+"/workspaces",{waitUntil:"domcontentloaded"});
    await page.getByRole("heading",{name:/空间/,exact:false}).first().waitFor();
    const noModelPath=new URL(page.url()).pathname;
    const model=await api("POST","/api/llm/models",{provider:"llamacpp",label:"本机回答评测",model:modelName,base_url:"http://127.0.0.1:"+tap.address().port+endpoint.pathname,
      api_format:"openai",temperature:0,max_tokens:384,invoke_timeout_ms:240000});
    await api("POST","/api/llm/models/"+model.id+"/verify");await api("POST","/api/llm/models/"+model.id+"/activate");
    const newConversation=async title=>{const c=await api("POST","/api/conversations",{title,use_default_workspace:true});await page.goto(origin+"/chat/"+c.id,{waitUntil:"domcontentloaded"});await chat.waitFor();return c.id;};
    async function turn(name,prompt,judge) {
      const previous = scenarios.findLast(s => "/chat/" + s.conversation === new URL(page.url()).pathname);
      if (previous) await page.locator('article[data-message-id="' + previous.assistant_id + '"]').waitFor();
      await chat.fill(prompt);
      const startCount=await page.locator("article .conversation-message-assistant").count();
      const since=modelCalls.length;
      const start = performance.now();
      let firstVisible = null;
      await page.getByRole("button",{name:"发送消息",exact:true}).click();
      try{
        const first = await page.waitForFunction(count => {
          const node = document.querySelector(".conversation-streaming-message .conversation-markdown")
            || document.querySelectorAll("article .conversation-message-assistant")[count]?.querySelector(".rich-message, .conversation-markdown");
          return document.querySelector(".conversation-error-notice") || node?.innerText.trim();
        },startCount,{timeout:180000});
        await first.dispose();
        firstVisible = Math.round(performance.now() - start);
        await page.waitForFunction(count=>document.querySelector(".conversation-error-notice") || (document.querySelectorAll("article .conversation-message-assistant")[count]?.querySelector(".conversation-markdown, .rich-message") && !document.querySelector(".conversation-streaming-message")),startCount,{timeout:180000});
        const errorNotice = page.locator(".conversation-error-notice");
        if (await errorNotice.count()) throw new Error(await errorNotice.innerText());
        if (modelCalls.slice(since).some(call => call.provider_error)) throw new Error("Model returned an SSE error");
      }catch(error){
        const notice=(await page.locator("body").innerText()).slice(-1000);
        scenarios.push({name,prompt,result:"incomplete",notice,calls:modelCalls.slice(since)});await writeFile(join(evidenceDir,"quality-progress.json"),JSON.stringify(scenarios,null,2));throw error;
      }
      const answerBubble = page.locator("article .conversation-message-assistant").last();
      const answer = await answerBubble.locator(":scope > .conversation-markdown, :scope > .rich-message").first().innerText();
      const timing = {first_visible_ms:firstVisible,completed_ms:Math.round(performance.now()-start)};
      const calls=modelCalls.slice(since);
      const id = new URL(page.url()).pathname.split("/").pop();
      const row = await api("GET", "/api/conversations/" + id);
      const expectedRole = name === "role" ? ["interaction-language-partner", "口语搭档"] : ["story", "story_followup", "terse_continue"].includes(name) ? ["interaction-storyteller", "小涟故事屋"] : null;
      const roleMatches = !expectedRole || row.selected_agent_id === expectedRole[0]
        && calls.some(call => call.stream && call.agent === expectedRole[1]);
      const lastAssistant = row.messages.filter(message => message.role === "assistant").at(-1);
      assert.equal(row.messages.filter(m=>m.role === "user").at(-1)?.content,prompt,"stale conversation after " + name);
      assert.equal(await answerBubble.locator("xpath=ancestor::article").getAttribute("data-message-id"),lastAssistant?.id,"rendered answer does not match stored final message");
      assert.ok(lastAssistant?.content?.trim(), "Missing persisted assistant for " + name);
      for (const earlier of scenarios.filter(s => s.conversation !== id)) {
        const crossTalk = calls.some(call => JSON.stringify(call.user_turns).includes(earlier.prompt));
        assert.ok(!crossTalk, "Another conversation appeared in model input for " + name);
      }
      const tableRows = await answerBubble.locator("table tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.trim())));
      scenarios.push({name,prompt,answer,conversation:id,assistant_id:lastAssistant.id,
        persisted_content:lastAssistant.content,selected_agent_id:row.selected_agent_id ?? null,
        content_matches:judge(answer,tableRows),role_matches:roleMatches,meets_criterion:judge(answer,tableRows) && roleMatches,...timing,calls});
      console.log(name,JSON.stringify({...timing,prompt_tokens:calls.map(c=>c.prompt_tokens),answer:answer.slice(0,140)}));
      await writeFile(join(evidenceDir,"quality-progress.json"),JSON.stringify(scenarios,null,2));
    }
    await newConversation("季节与续接");
    await turn("short","春天之后是什么季节？只答季节名称。",s=>/^夏[天季]?[。！!\s]*$/.test(s.trim()));
    await turn("followup","把刚才的答案改成英文。只答一个词。",s=>/^summer[.!\s]*$/i.test(s.trim()));
    await newConversation("两天安排");
    await turn("table","只输出一个两列表格。表头为日期、安排。周一阅读，周二复习。",(_text,rows)=>JSON.stringify(rows)===JSON.stringify([["日期","安排"],["周一","阅读"],["周二","复习"]]));
    await newConversation("附件问答");
    await page.locator('input[type="file"]').first().setInputFiles({name:"校准记录.txt",mimeType:"text/plain",buffer:Buffer.from("记录名称：温度计复核。校准编号：B72。复核日期：6月19日。复核人：小林。")});
    await page.waitForFunction(()=>document.querySelector('[aria-label="预览附件 校准记录.txt"]')?.disabled===false);
    await turn("document","从附件中找出校准编号和复核日期，按“编号 / 日期”回答。",s=>/^B72\s*[/／]\s*6\s*月\s*19\s*日[。.]?$/.test(s.trim()));
    await page.goto(origin+"/agents?agent=interaction-language-partner",{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"用这个角色聊天"}).click();
    await turn("role","我们在咖啡馆练习英语，你是店员。请用一句英语问我想喝什么。",isCafeQuestion);
    await page.goto(origin+"/agents?agent=interaction-storyteller",{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"用这个角色聊天"}).click();
    await turn("story","来讲一个互动故事。小雨带着铜铃走进灯塔，请写开场，让我选择敲门或摇铃。",s=>
      s.includes("小雨") && s.includes("灯塔") && s.includes("敲门") && /摇.{0,3}铃/.test(s));
    await turn("story_followup","我选摇铃。继续讲它发出声音后发生的事。",s=>
      /铃/.test(s) && /响|声|叮/.test(s) && /小雨|灯塔/.test(s));
    await page.reload({waitUntil:"domcontentloaded"});
    await chat.waitFor();
    const previousStory = scenarios.find(s => s.name === "story_followup").answer;
    await turn("terse_continue","继续。",s => /小雨|灯塔|铜铃/.test(s) && s.split(/[，。！？、\n]/)
      .some(clause => clause.trim().length >= 8 && !previousStory.includes(clause.trim())));
    const saved = new Map();
    const records = row => row.messages.map(({id,role,content,tool_calls,tool_call_id}) =>
      ({id,role,content,tool_calls,tool_call_id}));
    for (const id of new Set(scenarios.map(s => s.conversation))) {
      const row = await api("GET", "/api/conversations/" + id);
      saved.set(id,{messages:records(row),selected_agent_id:row.selected_agent_id});
    }
    await page.goto("about:blank");
    await restartBackend();
    for (const [id,before] of saved) {
      const row = await api("GET", "/api/conversations/" + id);
      assert.deepEqual(records(row),before.messages);
      assert.equal(row.selected_agent_id,before.selected_agent_id);
      const expected = scenarios.filter(s => s.conversation === id);
      assert.deepEqual(row.messages.filter(m=>m.role==="user").map(m=>m.content),expected.map(s=>s.prompt));
      for (const item of expected) {
        const stored = row.messages.find(m=>m.id===item.assistant_id);
        assert.equal(stored?.content,item.persisted_content);
      }
    }
    return {persistence:"exact user and assistant turns verified after backend restart",status:"measured",model:modelName,noModelPath,criteria:"short exact season; followup one English word; exact table cells; attachment facts in requested slash format; café role asks one English question; story includes the setting and both choices; continuation uses bell sound and prior character or setting; bare continue retains the setting and adds a new narrative clause",scenarios};
  } finally {tap.closeAllConnections();await new Promise(r=>tap.close(r));}
}
