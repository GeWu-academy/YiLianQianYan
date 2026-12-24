import {userInfo} from "node:os";
// Run through the isolated Windows fixture. No personal data or application keys.
// --baseline captures the previous binary's prompt volumes using only local responses.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {join,basename,dirname} from "node:path";
import {tmpdir} from "node:os";
import {realpath} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {readFile,writeFile} from "node:fs/promises";
import {invokeModel,asReply} from "./annotation-context.mjs";

const shared=[
  "入馆前先在服务台领取参观手册，核对展厅当日开放路线。不同小组的领队各自保管导览设备，清点完成后统一归还。若当天展区临时调整，按工作人员公布的通行方向前往下一站。休息区不计入展陈长度，本段仅说明入场流程，与车辆数量和费用无关。",
  "活动复盘按到场、讲解、讨论与离场的顺序记录。讲解员可以补充观察到的现象，未核实的结论应单独标注。各场次的记录互相独立，不允许用另一场的参与人数补全本场缺失的信息。服务反馈只用于整理接待流程。",
  "整理照片时按主题与拍摄区域分组，保留原始时间与位置说明。出现同一展品的多个观察角度时，应先写清角度差异再比较。已无法确认归属的材料移至待核对栏，由负责记录的同学在下次讨论时说明来源。归档描述不代表实际支出。",
  "自然观察区的讲解先展示标本，再由小组提出辨认依据。记录纸上应分别说明观察、假设与证据。讲解结束后可以返回原展柜核对标识，也可以在讨论区请同组同学补充不同看法。导览顺序不改变已核定的报名人数。",
  "场馆入口设有独立的临时寄存点，离场时凭领用记录归还物品。志愿服务的工作交接由当班人员签字确认。清点时若有疑问，优先核对本场活动的清单，不引用别的场次。该记录用于培训，没有调整交通方案的效力。",
  "访谈纪要按照提问的先后顺序归档，重复意见归入同一个主题。引用原话时保留上下文，补充说明应和受访者原意区分开。未完成的表格由负责人补齐后归档。人员安排、设备采购和交通费用分别核算，不跨项目合计。",
  "主展厅以地方文化为脉络，参观者可以先看地理分布图，再走到实物展柜比较材料与工艺。体验区的操作要点写在台面右侧。展品标签中用于教学的示例数字不作为当日接待、车辆与财政结算的依据。资料只供复习。",
  "讨论结束后，记录员把仍有分歧的问题发回小组核对，保留相互矛盾的原始说法。图片中的说明与文字纪要应当能够互相印证。需要进一步查证的材料单独标注，不将计划中的安排当作已发生的事实。"
];
const denseParts=[
  "The instrument log for segment {i} records the sampling sequence and the return route. The observer checked the reference surface before the afternoon shift.",
  "Record {i} concerns archive lighting and the location of the display. Photographs are filed by viewpoint and season; the route sketch is descriptive only.",
  "The second review of station {i} compared independent readings and flagged missing entries for inspection. Corrections must retain the original observer's wording.",
  "Team {i} sorted specimens by collection site, preserved the handwritten labels, and kept observations separate from interpretations for discussion during the next session.",
  "The survey team filed its sketch at point {i} after documenting the surroundings. The reviewer kept the description of the sampling frame separate from the final interpretation.",
  "A field notebook at site {i} was checked against the return journey log. The access route and the reporting date are included for traceability, without a purchase record."
];
const privateText="荧光粉私人未同步批注";
const outsider="隔离会议的橙色批注";
const settingsByMode={auto:{n:320,groups:37,size:16,seats:48,price:385,book:18,qty:27,off:36},
                     work:{n:400,groups:46,size:13,seats:41,price:428,book:23,qty:31,off:29}};
function materials(mode,dense){
  const {n,groups,size,seats,price,book,qty,off}=settingsByMode[mode];
  const count=dense?208:n;
  return Array.from({length:count},(_,index)=>{
    const i=index+1;
    const label=(dense?"资料":"场次")+String(i).padStart(3,"0");
    const fact=dense?(
      i===1?"甲区的岸线手册订单，单价为 "+book+" 元。":
      i===105?"甲区购买岸线手册共 "+qty+" 本。":
      i===208?"甲区的岸线手册订单整单抵扣 "+off+" 元，无其他费用。":
      "乙区测绘实习第 "+i+" 站，与甲区的采购无关。"):(
      i===1?"「青禾展馆」本次活动的参观团代号为「芦苇计划」。":
      i===201?"「芦苇计划」有 "+groups+" 组，每组 "+size+" 人，包车线路叫「苍鹭专线」。":
      i===317?"「苍鹭专线」每辆大巴能坐 "+seats+" 名参观者，仅安排这些参观者。":
      i===n?"「苍鹭专线」同规格车辆按每辆 "+price+" 元收费，不额外加价。":
      i===37?"「青果展馆」的其他活动每辆车可坐 29 人，单价为 258 元。":
      "乙区场次 "+i+"，本场主题为"+["自然","民俗","历史","工艺","建筑","影像"][i%6]+"。");
    const body=dense?Array.from({length:4},(_,j)=>denseParts[(i+j)%6].replace("{i}",String(i))).join(" ")+"\n"+fact:
      Array.from({length:7},(_,j)=>shared[(i+j*(i%2?1:3))%8]).join("")+"\n"+fact;
    assert(body.length<=1500);
    return {i,label,fact,body};
  });
}

export async function exerciseNoteScale({main,invoke,port,output,report,workspace,fixtureData}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const before=process.argv.includes("--baseline"),paid=process.argv.includes("--deepseek-scale");
  const verify=process.argv.includes("--verify-replies");
  const archive=verify?JSON.parse(await readFile(join(process.env.YILIAN_SCALE_RECORDING,"scale.json"),"utf8")):null;
  if(paid)assert(!before&&process.env.YILIAN_NOTE_PROVIDER);
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const res=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,redirect:"error",signal:AbortSignal.timeout(180000),
      headers:{"X-Yilian-Control-Session":token,"Content-Type":"application/json"},body:value===undefined?undefined:JSON.stringify(value)});
    if(!res.ok)throw new Error(method+" "+path+" "+res.status+" "+value?.quote+" "+(await res.text()).slice(0,180));
    return res.headers.get("content-type")?.includes("event-stream")?res.text():res.json();
  };
  const file=join(output,"scale.json");
  const previous=process.argv.includes("--resume")?JSON.parse(await readFile(file,"utf8")):{rows:[]};
  const data=report.noteScale={before,paid,fixtures:[],rows:[]};
  const save=()=>writeFile(file,JSON.stringify(data,null,2));
  let mode,items,source,stage;
  const relay=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const piece of req)chunks.push(piece);
      const body=JSON.parse(Buffer.concat(chunks));
      const end=raw=>res.writeHead(200,{"Content-Type":body.stream?"text/event-stream":"application/json"}).end(raw);
      if(stage==="seed")return end(asReply(body.stream?source:"{}",body.stream));
      const payload=JSON.stringify(body.messages);
      const reduction=!body.stream&&payload.includes("分批整理注释");
      if(!reduction&&!body.stream){
        stage.classifiers++;
        return end(asReply("{}",false));
      }
      const row=stage;
      assert.equal(body.model,"deepseek-chat");
      const user=body.messages.filter(m=>m.role==="user").at(-1).content;
      const system=body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
      const context=reduction?JSON.parse(user).records:system;
      const entry={type:reduction?"extract":"answer",tools:body.tools?.length??0,
        bytes:Buffer.byteLength(payload),chars:payload.length,labels:[...context.matchAll(/\[注释 (\d+)\]/g)].map(m=>Number(m[1])),
        leaked:payload.includes(privateText)||payload.includes(outsider),
        scope:system.split("\n").find(line=>line.includes("本次指定范围匹配")),
        priorQuestion:body.messages.filter(m=>m.role==="user").length>1,
        messages:body.messages.length,dictionary:system.includes("相同原句只列一次"),
        stale:row.withdrawn&&payload.includes(items[316].fact)};
      const index=row.requests.length;
      row.requests.push(entry);await save();
      assert(!entry.leaked);
      if(!before){
        assert(!entry.stale);
        assert.equal(entry.tools,0);
        if(!reduction){
          assert.equal(user,row.question);
          if(row.kind==="ordinal"||row.kind==="two"){
            assert(!entry.priorQuestion);
            assert(!payload.includes("LIM-OLD"));
          }
          if(row.expect){
            const extracts=row.requests.filter(r=>r.type==="extract");
            const labels=extracts.length?extracts.flatMap(r=>r.labels):entry.labels;
            assert.deepEqual(labels,row.expect);
          }
        }
      }
      if(verify && ["ordinal","focus","missing"].includes(row.kind)){
        assert(!context.includes("记录纸上应分别说明")&&!context.includes("活动复盘按到场"),"shared paragraph still present");
        assert(row.expect.every(i=>context.includes(items[i-1+(row.withdrawn&&i>=317?1:0)].fact)));
      }
      const archived=archive?.rows.find(r=>r.mode===mode&&r.kind===row.kind&&r.question===row.question);
      const fresh=["ordinal","focus","missing"].includes(row.kind)||(mode==="work"&&["repeat","edited"].includes(row.kind)&&!reduction);
      if(verify && row.live && !fresh){
        const old=archived.requests.find(o=>o.type===entry.type&&o.answer&&o.labels.join(",")===entry.labels.join(","))
          ?? (!reduction?archived.requests.find(o=>o.type==="answer"&&o.answer):null);
        assert(old?.answer&&old.model?.startsWith("deepseek"),"missing previous model result for "+row.kind);
        Object.assign(entry,{answer:old.answer,model:old.model,replayed:true});
        // Replay the observed length stop once. The unchanged retry must use both
        // successfully split children instead of repeating this failed parent.
        const truncated=reduction&&old.usage.output===1400;
        entry.cut=truncated;
        await save();
        const raw=asReply(old.answer,body.stream);
        return end(truncated?raw.replace('"finish_reason":"stop"','"finish_reason":"length"'):raw);
      }
      if(verify&&row.live)assert(fresh&&!reduction);
      const prior=previous.rows.find(r=>r.mode===mode&&r.kind===row.kind&&r.question===row.question)?.requests[index];
      if(row.live&&prior?.answer&&prior.model?.startsWith("deepseek")){
        assert.deepEqual(prior.labels,entry.labels);
        Object.assign(entry,{answer:prior.answer,model:prior.model,usage:prior.usage,resumed:true});
        await save();return end(asReply(prior.answer,body.stream));
      }
      for(const m of body.messages)if(typeof m.content==="string")m.content=m.content.split(workspace).join("示例工作区").replace(/[a-z]:[\\/][^\r\n]*?yilian-widget-release-[^ \r\n]*/gi,"示例工作区");
      assert(!JSON.stringify(body).includes(userInfo().username));
      body.max_tokens=Math.min(body.max_tokens||1400,1400);
      let raw;
      if(row.live){
        raw=await invokeModel(body);
      }else{
        const facts=items.filter(item=>context.includes(item.fact)&&/甲区|青禾展馆|苍鹭专线|芦苇计划/.test(item.fact)).map(t=>t.fact);
        raw=asReply(reduction?facts.join(" ")||"本批没有有关记录。":"LIM-OLD 测试答复。",body.stream);
      }
      const parts=body.stream?raw.split("\n").filter(s=>s.startsWith("data:")&&!s.includes("[DONE]")).map(s=>JSON.parse(s.slice(5))):[JSON.parse(raw)];
      assert(!parts.some(p=>p.choices?.some(c=>c.delta?.tool_calls?.length||c.message?.tool_calls?.length)));
      entry.answer=(body.stream?parts.map(p=>p.choices?.[0]?.delta?.content??"").join(""):parts[0].choices[0].message.content)?.trim();
      entry.model=parts[0].model;
      const usage=parts.findLast(p=>p.usage)?.usage;
      if(usage)entry.usage={input:usage.prompt_tokens,output:usage.completion_tokens,hit:usage.prompt_cache_hit_tokens};
      await save();
      if(row.live)assert(entry.answer&&entry.model.startsWith("deepseek")&&entry.usage.input>0);
      end(raw);
    }catch(e){report.relayError=String(e).slice(0,390);res.writeHead(502).end();}
  });
  try{
    relay.listen(0,"127.0.0.1");await once(relay,"listening");
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,compaction:{...settings.compaction,context_window:96000},
      model:{...settings.model,provider:"deepseek",name:"deepseek-chat",base_url:"http://127.0.0.1:"+relay.address().port+"/v1",
        temperature:0,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null,max_tokens:1700,invoke_timeout_ms:95000}});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    const seed=async(title,records)=>{
      stage="seed";
      source="课后项目资料\n\n"+records.map(item=>item.label).join("、")+"、私人草稿。";
      const path="conversations/"+(await api("POST","conversations",{title})).id;
      const id=path.split("/")[1];
      await api("PUT",path+"/mode",{mode});
      await api("POST","chat",{conversation_id:id,workspace_mode:mode,message:"按原顺序列出资料代号，纯文字即可。"});
      const message=(await api("GET",path)).messages.find(m=>m.role==="assistant"&&m.content.includes("课后项目资料"));
      assert(message);
      const add=async(quote,body,sync_memory)=>{
        const start=message.content.indexOf(quote);
        assert(start>=0);
        return api("POST",path+"/annotations",{message_id:message.id,quote,start,end:start+quote.length,body,origin:"user",sync_memory});
      };
      if(process.argv.includes("--lock-test")&&records.length===1){
        assert(!paid);
        const data=await realpath(fixtureData);
        assert.equal(dirname(data),dirname(await realpath(workspace)));
        assert(basename(dirname(data)).startsWith("yilian-widget-release-"));
        assert.equal(dirname(dirname(data)),await realpath(tmpdir()));
        const reg=JSON.parse(await readFile(join(data,"profile-registry.json"),"utf8"));
        const file=await realpath(join(data,"profiles",reg.profiles[reg.active_profile_id].directory_name,"app.db"));
        assert.equal(dirname(dirname(dirname(file))),data);
        const db=new DatabaseSync(file);
        db.exec("BEGIN IMMEDIATE");
        const t=performance.now();
        const result=add(records[0].label,records[0].body,true).then(r=>({id:r.id,ms:performance.now()-t}),e=>({error:String(e),ms:performance.now()-t}));
        await new Promise(resolve=>setTimeout(resolve,350));db.exec("ROLLBACK");db.close();
        report.contention=await result;
        const all=await api("GET",path+"/annotations");
        report.contention.written=all.length;
        assert(report.contention.id&&all.length===1&&all[0].id===report.contention.id,JSON.stringify(report.contention));
        return {path,id,notes:all};
      }
      const notes=[],start=performance.now();
      for(const item of records.slice().reverse())notes.unshift(await add(item.label,item.body,true));
      await add("私人草稿",privateText,false);
      const all=await api("GET",path+"/annotations");
      assert.equal(all.filter(n=>n.sync_memory).length,records.length);
      if(records.length>1){
        const sizes=records.map(item=>item.body.length);
        data.fixtures.push({mode,title,records:records.length,chars:sizes.reduce((a,b)=>a+b,0),min:Math.min(...sizes),max:Math.max(...sizes),seedMs:Math.round(performance.now()-start)});
        await save();
      }
      return {path,id,notes};
    };
    const open=async id=>{
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);await main.reload({waitUntil:"domcontentloaded"});
      await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
      await main.locator(".message-annotations").first().waitFor({timeout:20000});
      await main.waitForTimeout(650);
    };
    const ask=async(chat,kind,question,expect,real=true,withdrawn=false)=>{
      const row=stage={mode,kind,question,expect,withdrawn,live:paid&&real,classifiers:0,requests:[]};
      data.rows.push(row);
      const field=main.locator(".composer-card textarea").last();
      await field.fill(question);
      await main.waitForTimeout(320);
      await main.locator('.composer-card button[aria-label="发送消息"]:enabled').waitFor();
      assert.equal(await field.inputValue(),question);
      const previousCount=(await api("GET",chat.path)).messages.filter(m=>m.role==="user"&&m.content===question).length;
      const started=performance.now();
      const [req]=await Promise.all([main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat"),field.press("Enter")]);
      assert.equal(req.postDataJSON().workspace_mode,mode);
      const end=Date.now()+225000;
      while(Date.now()<end){
        const info=await api("GET",chat.path);
        const users=info.messages.filter(m=>m.role==="user"&&m.content===question);
        if(users.length>previousCount&&info.run_status==="completed"){
          const reply=info.messages.filter(m=>m.role==="assistant").at(-1);
          if(reply.created_at<users.at(-1).created_at){await main.waitForTimeout(190);continue;}
          const view=main.locator('article[data-message-id="'+reply.id+'"] .conversation-message-assistant .conversation-markdown').first();
          await view.waitFor({state:"visible",timeout:15000});
          row.ms=Math.round(performance.now()-started);row.answer=reply.content.trim();
          row.displayed=true;await save();
          if(!before&&kind==="count"){
            assert.equal(row.requests.length,0);
            assert.equal(row.answer,String(items.length));
          }else{
            assert(row.requests.length&&row.requests.at(-1).answer===row.answer);
          }
          if(!before)assert.equal(row.classifiers,0);
          if(paid&&["all","ordinal","focus","missing","repeat","edited","count"].includes(kind)){
            await main.waitForTimeout(430);await view.screenshot({path:join(output,mode+"-"+kind+".png"),animations:"disabled"});
          }
          return row;
        }
        if(["failed","waiting_input","waiting_approval"].includes(info.run_status))throw Error(kind+" "+info.run_status);
        await main.waitForTimeout(190);
      }
      throw Error("timeout "+kind);
    };
    for(mode of ["auto","work"]){
      await seed("其他会话",[{label:"场次001",body:outsider}]);
      if(process.argv.includes("--lock-test")){report.steps.push("临时写锁释放后只保存一次");break;}
      items=materials(mode,false);
      const normal=await seed("场馆长注释 "+mode,items);
      await open(normal.id);
      const ids=items.map(t=>t.i);
      const n=items.length;
      await ask(normal,"all","综合本对话全部同步注释，青禾展馆本次活动共有多少人，最少需要几辆同规格大巴，包车总价多少元？给出简短算式。",ids);
      await ask(normal,"ordinal","那第201条的结论呢？",[201]);
      await ask(normal,"two","第317条和第201条分别是什么？",[317,201],false);
      await ask(normal,"count","当前同步注释有多少条？只回答数字",[],false);
      await ask(normal,"focus","综合全部同步注释，只关注「青禾展馆」本次活动，按线路核对车费，简短回答。",[1,201,317,n]);
      const seat=normal.notes[316];
      await api("PUT",normal.path+"/annotations/"+seat.id,{body:seat.body,origin:"user",sync_memory:false,expected_revision:seat.revision});
      await open(normal.id);
      await ask(normal,"missing","综合全部同步注释，只关注「青禾展馆」本次活动，现在能否确定人数、车数、总价？简短回答。",[1,201,n-1],true,true);
      await ask(normal,"assume","那如果临时补充每车能坐 50 人呢？",[1,201,n-1],false,true);
      items=materials(mode,true);
      const dense=await seed("独立长记录 "+mode,items);await open(dense.id);
      const question="根据全部同步注释，岸线手册甲区订单最终要付多少钱？给出算式。";
      const cold=await ask(dense,"cold",question,null);
      const repeat=await ask(dense,"repeat","再算一次。",null);
      const original=dense.notes[0];
      const changed=items[0].body.replace(settingsByMode[mode].book+" 元。",(settingsByMode[mode].book+1)+" 元。");
      await api("PUT",dense.path+"/annotations/"+original.id,{body:changed,origin:"user",sync_memory:true,expected_revision:original.revision});
      items[0].body=changed;
      items[0].fact=items[0].fact.replace(settingsByMode[mode].book+" 元。",(settingsByMode[mode].book+1)+" 元。");
      await open(dense.id);
      const edited=await ask(dense,"edited",question,null);
      if(!before){
        assert(cold.requests.length>1);
        assert.equal(repeat.requests.length,1);
        assert.equal(edited.requests.length,2);
      }
      report.steps.push(mode+" 已核对全部、短问、点选、撤回、重复查询及修订。");
    }
  }catch(e){
    await main.screenshot({path:join(output,"error.png")}).catch(()=>{});
    throw e;
  }finally{
    await save();relay.closeAllConnections();relay.close();
  }
}
