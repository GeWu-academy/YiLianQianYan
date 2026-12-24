import {userInfo} from "node:os";
// Private WebView2, temporary profile, real note APIs. By default all answers
// are controlled. Paid mode needs both an explicit flag and a capped QA relay.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {join} from "node:path";
import {readFile,writeFile} from "node:fs/promises";
import {invokeModel,asReply} from "./annotation-context.mjs";

const scenarios={
  auto:{n:17,rate:3,time:8,cap:20,price:7,units:12,off:9},
  work:{n:25,rate:5,time:7,cap:40,price:9,units:15,off:12}
};
const privateNote="仅本地笔记暮色蓝";
const crossNote="其他对话私有香杉";
function makeItems(mode,long,explicit=false) {
  const {n,rate,time,cap,price,units,off}=scenarios[mode];
  const count=long?17:n;
  return Array.from({length:count},(_,index)=>{
    const number=index+1;
    const label="记录"+String(number).padStart(2,"0");
    const code=(long?"L":mode==="auto"?"A":"W")+String(101+(number*157)%883);
    // Unique excerpts keep the over-budget test independent of shared-template packing.
    const filler=long?Array.from({length:20},(_,j)=>"记录"+number+"第"+(j+1)+"段归档说明只涉及整理材料的日期、所属课程和校对进度，不涉及订单金额或品类。").join(""):"附录只交代材料的归档过程。整理时先按课程分类，再按项目校对，检查标题与来源是否一致。".repeat(7);
    const text=long?
      (number===1?"甲班采购每本练习册单价为 "+price+" 元。":
       number===9?"甲班采购练习册共 "+units+" 本。":
       number===17?(explicit?"甲班本次采购练习册的整笔订单抵扣 ":"甲班整笔订单抵扣 ")+off+" 元，没有额外费用。":
       "这份是乙班的归档说明，不属于甲班订单。"):
      (number===1?"甲组水泵以每分钟 "+rate+" 升的恒定速率注水。":
       number===9?"甲组水泵实际运行时间为 "+time+" 分钟。":
       number===count?"甲组水箱起初为空，容量为 "+cap+" 升，多余的水会溢出，无其他损耗。":
       number===4?"乙组水泵每分钟 19 升，乙组与甲组无关。":
       number===10?"乙组水箱可容纳 72 升。":
       "其他课程的归档索引，与注水实验无关。");
    return {number,label,code,text,body:"核对码 "+code+"。"+(long||number===count?filler:"")+text};
  });
}

export async function exerciseAnnotationBatches({main,invoke,port,output,report,workspace}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const live=process.argv.includes("--deepseek-batches");
  const recheck=process.argv.includes("--recheck-order");
  const originals=recheck?JSON.parse(await readFile(join(process.env.YILIAN_BATCH_RECORDS,"batches.json"),"utf8")):[];
  if(live)assert(process.env.YILIAN_NOTE_PROVIDER);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const result=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",
      signal:AbortSignal.timeout(180000),headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:value===undefined?undefined:JSON.stringify(value)});
    assert(result.ok,method+" "+path+" "+result.status);
    return result.headers.get("content-type")?.includes("event-stream")?result.text():result.json();
  };
  const file=join(output,"batches.json");
  const previous=process.argv.includes("--resume")?JSON.parse(await readFile(file,"utf8")):[];
  const rows=report.batchChecks=[];
  const save=()=>writeFile(file,JSON.stringify(rows,null,2));
  let mode,items,source,stage;
  const relay=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks));
      const end=raw=>res.writeHead(200,{"Content-Type":body.stream?"text/event-stream":"application/json"}).end(raw);
      if(stage==="seed")return end(asReply(body.stream?source:"{}",body.stream));
      const all=JSON.stringify(body.messages);
      const reduction=!body.stream&&all.includes("分批整理注释");
      if(!body.stream&&!reduction)return end(asReply("{}",false));
      const row=stage;
      assert.equal(body.model,"deepseek-chat");
      const system=body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
      const user=body.messages.filter(m=>m.role==="user").at(-1).content;
      const context=reduction?JSON.parse(user).records:system;
      const entry={type:reduction?"extract":"answer",tools:body.tools?.map(t=>t.function.name)??[],
        copies:items.filter(i=>context.includes(i.code)).map(i=>i.number),
        privateLeak:all.includes(privateNote)||all.includes(crossNote),
        withdrawnLeak:row.withdrawn&&(all.includes(items[0].code)||all.includes(items[0].text))};
      const index=row.requests.length;
      row.requests.push(entry);await save();
      assert(!entry.privateLeak&&!entry.withdrawnLeak);
      assert.deepEqual(entry.tools,[],"unrelated tools in batch answer");
      if(reduction){
        assert(row.kind==="long"||row.kind==="failure");
        const start=row.requests.slice(0,index).reduce((sum,r)=>sum+r.copies.length,0);
        assert(entry.copies.length>0);
        const expected=items.slice(start,start+entry.copies.length);
        assert.deepEqual(entry.copies,expected.map(i=>i.number));
        assert(expected.every(i=>context.includes(i.text)),"an annotation tail is missing");
        if(row.kind==="failure"&&index===1){
          entry.simulatedFailure=true;await save();res.writeHead(502).end();return;
        }
      }else{
        assert.equal(user,row.question);
        entry.scope=system.split("\n").find(s=>s.includes("本次指定范围匹配"));
        entry.pages=Array.from(system.matchAll(/\[注释批次 (\d+)\/(\d+)\]/g),m=>m[0]);
        if(row.kind==="failure"){
          assert(system.includes("未完成全部综合"));
          assert(!entry.copies.length);
        }else if(row.kind==="long"){
          assert(index>=2);
          assert.deepEqual(row.requests.slice(0,index).flatMap(r=>r.copies),row.expected);
          assert(system.includes("各批次的汇总依据"));
          for(const summary of row.requests.slice(0,index))assert(system.includes(summary.answer));
        }else{
          assert.equal(index,0);
          if(["ninth","last"].includes(row.kind)){
            const pos=row.expected[0];
            assert(system.includes("[注释 "+pos+"]")&&system.includes("原列表第 "+pos+" 条"));
            assert(!system.includes("[注释 1]"));
          }
          assert.deepEqual(entry.copies,row.expected);
          assert(row.expected.every(id=>context.includes(items[id-1].text)));
          const pages=Math.ceil(row.expected.length/8);
          assert.equal(entry.pages.length,pages>1?pages:0);
          assert(entry.scope.includes("匹配 "+row.expected.length+" 条"));
        }
      }
      if(recheck&&row.kind==="all"){
        const recorded=originals.find(r=>r.mode===mode&&r.kind===row.kind&&r.question===row.question).requests[index];
        assert.deepEqual(recorded.copies,entry.copies);
        Object.assign(entry,{model:recorded.model,answer:recorded.answer,replayed:true});
        await save();return end(asReply(entry.answer,true));
      }
      if(recheck)assert(row.kind==="ninth"||(mode==="auto"&&row.kind==="long"));
      const prior=previous.find(r=>r.mode===mode&&r.kind===row.kind&&r.question===row.question)?.requests[index];
      if(row.live&&prior?.answer&&prior.model?.startsWith("deepseek")){
        assert.deepEqual(prior.copies,entry.copies);
        Object.assign(entry,prior,{replayed:true});
        await save();return end(asReply(entry.answer,body.stream));
      }
      for(const m of body.messages)if(typeof m.content==="string")m.content=m.content.split(workspace).join("示例工作区").replace(/[a-z]:[\\/][^\r\n]*?yilian-widget-release-[^ \r\n]*/gi,"示例工作区");
      assert(!JSON.stringify(body).includes(userInfo().username));
      body.max_tokens=Math.min(body.max_tokens??1200,1400);
      const raw=row.live?await invokeModel(body):asReply(reduction?"受控提炼，第 "+(index+1)+" 组。"+entry.copies.map(id=>items[id-1].text).join(""):"检查完成。",body.stream);
      const parts=body.stream?raw.split("\n").filter(s=>s.startsWith("data:")&&!s.includes("[DONE]")).map(s=>JSON.parse(s.slice(5))):[JSON.parse(raw)];
      entry.model=parts[0].model;
      assert(!parts.some(p=>p.choices?.some(c=>c.delta?.tool_calls?.length||c.message?.tool_calls?.length)));
      entry.answer=(body.stream?parts.map(p=>p.choices?.[0]?.delta?.content??"").join(""):parts[0].choices[0].message.content)?.trim();
      const usage=parts.findLast(p=>p.usage)?.usage;
      if(usage)entry.usage={input:usage.prompt_tokens,output:usage.completion_tokens};
      await save();
      if(row.live)assert(entry.answer&&entry.model?.startsWith("deepseek"));
      end(raw);
    }catch(e){
      report.relayError=String(e).slice(0,420);
      res.writeHead(502).end();
    }
  });
  try{
    relay.listen(0,"127.0.0.1");await once(relay,"listening");
    const settings=await api("GET","settings");
    const configure=async window=>api("PUT","settings",{...settings,
      compaction:{...settings.compaction,context_window:window},
      model:{...settings.model,provider:"deepseek",name:"deepseek-chat",base_url:"http://127.0.0.1:"+relay.address().port+"/v1",temperature:0,
        api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:1600,invoke_timeout_ms:90000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    const seed=async(title,records)=>{
      stage="seed";
      source="课堂材料标记\n\n"+records.map(i=>i.label).join("、")+"、私人草稿。";
      const {id}=await api("POST","conversations",{title});
      const path="conversations/"+id;
      await api("PUT",path+"/mode",{mode});
      await api("POST","chat",{conversation_id:id,workspace_mode:mode,message:"请给出学习资料的条目名称，纯文字就行。"});
      const message=(await api("GET",path)).messages.find(m=>m.role==="assistant"&&m.content.includes("课堂材料标记"));
      assert(message);
      const add=(quote,body,sync_memory)=>api("POST",path+"/annotations",{message_id:message.id,quote,body,start:message.content.indexOf(quote),end:message.content.indexOf(quote)+quote.length,origin:"user",sync_memory});
      const notes=[];
      for(const item of records.slice().reverse())notes.unshift(await add(item.label,item.body,true));
      await add("私人草稿",privateNote,false);
      return {id,path,notes};
    };
    const open=async id=>{
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);
      await main.reload({waitUntil:"domcontentloaded"});
      await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
      await main.locator(".message-annotations").first().waitFor();
      await main.waitForTimeout(550);
    };
    const ask=async(chat,kind,question,expected,withdrawn=false,real=true)=>{
      const row=stage={mode,kind,question,expected,withdrawn,live:live&&real,requests:[]};
      rows.push(row);
      const field=main.locator(".composer-card textarea").last();
      await field.fill(question);
      await main.waitForTimeout(280);
      assert.equal(await field.inputValue(),question);
      const [posted]=await Promise.all([main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat"),field.press("Enter")]);
      assert.equal(posted.postDataJSON().workspace_mode,mode);
      assert.equal(posted.postDataJSON().conversation_id,chat.id);
      const deadline=Date.now()+220000;
      while(Date.now()<deadline){
        const info=await api("GET",chat.path);
        if(info.messages.some(m=>m.role==="user"&&m.content===question)&&info.run_status==="completed"){
          const reply=info.messages.filter(m=>m.role==="assistant").at(-1);
          const last=row.requests.at(-1);
          assert(last?.answer&&last.type==="answer","no final answer");
          assert.equal(last.answer,reply.content.trim());
          const view=main.locator('article[data-message-id="'+reply.id+'"] .conversation-message-assistant .conversation-markdown').first();
          await view.waitFor({state:"visible",timeout:12500});
          row.displayed=true;
          await save();
          if(row.live){
            await main.waitForTimeout(550);
            await view.screenshot({path:join(output,mode+"-"+kind+".png"),animations:"disabled"});
          }
          return;
        }
        if(["failed","waiting_input","waiting_approval"].includes(info.run_status))throw Error(kind+" "+info.run_status);
        await main.waitForTimeout(230);
      }
      throw Error("timeout "+kind);
    };
    for(mode of ["auto","work"]){
      await configure(200000);
      items=makeItems(mode,false);
      await seed("隔离对话",[{label:"记录01",body:crossNote}]);
      const chat=await seed("跨批注释 · "+mode,items);
      await open(chat.id);
      const ids=items.map(i=>i.number);
      await ask(chat,"all","请综合本对话全部同步注释，按当前顺序列出每条核对码和总条数，再算出甲组的累计注水量、最终存水量和溢出量。",ids);
      await ask(chat,"ninth","那第九条呢？",[9]);
      if(recheck){
        if(mode==="auto"){
          await configure(32000);
          items=makeItems(mode,true,true);
          const clarified=await seed("试验附录 · 单笔订单",items);
          await open(clarified.id);
          await ask(clarified,"long","综合全部同步注释，甲班本次采购练习册共需支付多少钱？请列出依据和算式。",items.map(i=>i.number));
        }
        report.steps.push(mode+" 序号复测，前一轮采用相同材料重放。");
        continue;
      }
      if(!live)await ask(chat,"last","第十七条呢？",[17]);
      const first=chat.notes[0];
      if(mode==="auto"){
        await api("PUT",chat.path+"/annotations/"+first.id,{expected_revision:first.revision,sync_memory:false,body:first.body,origin:first.origin});
      }else{
        const g=await api("GET","memories/"+first.memory_id+"/governance");
        await api("POST","memories/"+first.memory_id+"/withdraw",{expected_revision:g.revision,reason:"撤回过时的实验速率"});
      }
      const list=await api("GET",chat.path+"/annotations");
      assert.equal(list.filter(n=>n.sync_memory).length,ids.length-1);
      await open(chat.id);
      await ask(chat,"missing","现在重新综合本对话全部同步注释，甲组的累计注水量、最终存水量和溢出量各是多少？",ids.slice(1),true);
      if(!live)await ask(chat,"gap","缺什么条件？",ids.slice(1),true,false);
      await ask(chat,"assume","那如果临时补充每分钟注水 2 升呢？",ids.slice(1),true);
      if(!live)await ask(chat,"check","请根据所有同步注释核对原记录，不沿用临时假设，哪些结果能确定？",ids.slice(1),true,false);
      await configure(32000);
      items=makeItems(mode,true);
      const long=await seed("试验附录 · "+mode,items);
      await open(long.id);
      await ask(long,"long","综合全部同步注释，试验附录中甲班购买练习册共需支付多少钱？请列出依据和算式。",items.map(i=>i.number));
      if(!live)await ask(long,"failure","再综合全部同步注释，试验附录中甲班的费用是多少？",[],false,false);
      report.steps.push(mode+" 已核对多批正文、序号、撤回、临时假设与长记录提炼。");
    }
  }catch(e){
    await main.screenshot({path:join(output,"test-error.png")}).catch(()=>{});
    throw e;
  }finally{
    await save();relay.closeAllConnections();relay.close();
  }
}
