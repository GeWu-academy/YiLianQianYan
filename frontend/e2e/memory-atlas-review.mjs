import assert from "node:assert/strict";
import {createServer} from "node:http";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";

async function recordChats(page, api, front, groups) {
  let reply = "";
  let continueReply;
  const model = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.writeHead(200, {"Content-Type":"application/json"});
      response.end(JSON.stringify({data: [{id:"atlas-transcript"}]}));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (JSON.parse(Buffer.concat(chunks)).stream) {
      response.writeHead(200, {"Content-Type":"text/event-stream"});
      const token = content => "data: "+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]})+"\n\n";
      response.write(token(reply.slice(0, 3)));
      await continueReply;
      response.end(token(reply.slice(3))+'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else {
      response.writeHead(200, {"Content-Type":"application/json"});
      response.end(JSON.stringify({id:"atlas-verify",choices:[{index:0,message:{role:"assistant",content:"收到"},finish_reason:"stop"}]}));
    }
  });
  await new Promise(done => model.listen(0,"127.0.0.1",done));
  const messages=[], conversations=[], journal=[];
  try {
    const card = await api("POST","/api/llm/models",{
      provider:"llamacpp",model:"atlas-transcript",label:"现场记录验收",api_format:"openai",
      base_url:"http://127.0.0.1:"+model.address().port+"/v1",temperature:0,max_tokens:128,invoke_timeout_ms:15000,
    });
    await api("POST","/api/llm/models/"+card.id+"/verify");
    await api("POST","/api/llm/models/"+card.id+"/activate");
    for (const [title,contents] of groups) {
      const {id} = await api("POST","/api/conversations",{title,use_default_workspace:true});
      conversations.push(id);
      await page.goto(front+"/chat/"+id);
      for (const text of contents) {
        reply = "已收到"+text.split(" · ")[0]+"的记录。";
        let finish;
        continueReply = new Promise(resolve => { finish = resolve; });
        await page.getByRole("textbox",{name:"聊天输入",exact:true}).fill(text);
        try {
          await page.getByRole("button",{name:"发送消息",exact:true}).click();
          await page.locator(".conversation-streaming-message").getByText("已收到",{exact:true}).waitFor();
          const pending = (await api("GET","/api/conversations/"+id)).messages.at(-1);
          assert.equal(pending.content,text);
          const duringStream = (await api("GET","/api/memories/activity?recent=false")).entries;
          assert.equal(duringStream.filter(entry=>entry.source_message_id===pending.id && entry.content===text).length,1);
        } finally {
          finish();
        }
        await page.getByText(reply,{exact:true}).first().waitFor();
        await page.waitForFunction(() => !document.querySelector(".conversation-streaming-message"));
        const turns = (await api("GET","/api/conversations/"+id)).messages.filter(m=>["user","assistant"].includes(m.role)&&m.content.trim());
        assert.deepEqual(turns.slice(-2).map(m=>[m.role,m.content]),[["user",text],["assistant",reply]]);
        const entries=(await api("GET","/api/memories/activity?recent=false")).entries;
        for (const turn of turns.slice(-2)) {
          const matches=entries.filter(entry=>entry.source_message_id===turn.id && entry.kind===(turn.role==="user"?"chat_message":"assistant_message"));
          assert.equal(matches.length,1);
          assert.equal(matches[0].content,turn.content);
          assert.equal(matches[0].revision_times.length,1);
          journal.push({source:turn.id,role:turn.role,entry:matches[0].id,conversation:id,original:turn.content});
        }
        messages.push({id:turns.at(-2).id,conversation:id,text});
      }
    }
  } finally {
    model.closeAllConnections();
    await new Promise(done=>model.close(done));
  }
  return {messages,conversations,journal};
}

async function followSource(page, link, entry) {
  const path = "/chat/"+entry.conversation+"?message="+entry.source;
  assert.equal(await link.getAttribute("href"),path);
  await link.click();
  await page.waitForURL(url => url.pathname+url.search===path);
  const focused = page.locator('[data-message-id="'+entry.source+'"]:focus');
  await focused.getByText(entry.original,{exact:true}).waitFor();
}

async function reviewJournal(page, api, front, evidence, entries) {
  const examples = entries.slice(0,2);
  const journal = page.getByRole("region",{name:"底层记忆",exact:true});
  const dialog = page.getByRole("dialog");
  async function openJournal() {
    await page.goto(front+"/memory");
    await page.getByRole("tab",{name:"底层记忆",exact:true}).click();
  }
  await openJournal();
  for (const entry of examples) {
    await journal.getByRole("button").filter({hasText:entry.original}).click();
    const versions = [entry.original,entry.original+"（小组复核）",entry.original+"（项目归档）"];
    for (const text of versions.slice(1)) {
      await dialog.getByRole("button",{name:"修订当前摘录"}).click();
      await dialog.getByRole("textbox",{name:"修订底层摘录"}).fill(text);
      await dialog.getByRole("button",{name:"保存新版本"}).click();
      await dialog.getByText(text,{exact:true}).waitFor();
    }
    const history = (await api("GET","/api/memories/activity/"+encodeURIComponent(entry.entry))).versions;
    assert.deepEqual(history.map(v=>[v.revision,v.content]),versions.map((text,i)=>[i+1,text]).reverse());
    entry.versions = history;
    await dialog.getByRole("button",{name:"关闭",exact:true}).last().click();
  }

  await openJournal();
  await journal.getByRole("button",{name:"二维轨迹"}).click();
  const map = journal.getByRole("group",{name:"二维消息轨迹"});
  await map.getByRole("button").first().waitFor();
  assert.equal(await map.getByRole("button").count(),entries.length);
  assert.equal(await map.locator("path").count(),entries.length - new Set(entries.map(entry=>entry.conversation)).size);
  for (const entry of examples) {
    const dot = map.getByRole("button").filter({has:page.locator("title").filter({hasText:entry.versions[0].content})});
    await dot.press("Enter");
    await dialog.getByText(entry.versions[0].content,{exact:true}).waitFor();
    assert.equal(await dialog.getByLabel("记录版本").inputValue(),"3");
    await dialog.getByRole("button",{name:"关闭",exact:true}).last().click();
  }
  await page.screenshot({path:join(evidence,"journal-2d.png"),animations:"disabled"});
  for (const entry of examples) {
    await journal.getByRole("button",{name:"三维版本"}).click();
    const space = journal.getByRole("region",{name:"记忆网络立体视图"});
    const marker = space.locator('[data-version-id="'+entry.entry+'/2"][role=button]');
    await marker.press("Enter");
    await dialog.getByText(entry.versions[1].content,{exact:true}).waitFor();
    assert.equal(await dialog.getByLabel("记录版本").inputValue(),"2");
    await page.screenshot({path:join(evidence,"journal-3d-"+entry.role+"-v2.png"),animations:"disabled"});
    await followSource(page,dialog.getByRole("link",{name:"定位来源消息"}),entry);
    await openJournal();
  }
  await journal.getByRole("button",{name:"三维版本"}).click();
  await journal.locator('[data-version-id="'+examples[0].entry+'/3"][role=button]').waitFor();
  await page.screenshot({path:join(evidence,"journal-3d.png"),animations:"disabled"});
}

export async function reviewMemoryAtlas({page,api,base,front,headers,evidence,restartBackend}){
  const groups=[
    ["河道巡查 · 现场记录",["北桥采样 · 周宁负责桥下的水样复核。","河道测点 · 许岚已将上游观测点标记为 A-03。"]],
    ["社区访谈 · 小组纪要",["访谈分工 · 周宁邀请许岚共同完成社区访谈。","街区访谈 · 老街社区周五下午安排第一次访谈。"]],
    ["展览筹备 · 场地沟通",["纸本展签 · 许岚负责来源署名与字号。","布展时间 · 装台前需确认展签和现场照片。"]]
  ];
  const {messages,conversations,journal:journalEntries}=await recordChats(page,api,front,groups);
  await page.emulateMedia({reducedMotion:"reduce"});
  await reviewJournal(page,api,front,evidence,journalEntries);
  await writeFile(join(evidence,"chat-activity.json"),JSON.stringify({provider:"deterministic local SSE",entries:journalEntries},null,2));
  const records=[];
  await page.getByRole("tab",{name:"近期记忆",exact:true}).click();
  await page.getByRole("region",{name:"近期记忆",exact:true}).getByRole("button").filter({hasText:messages[0].text}).click();
  const promote = page.getByRole("dialog");
  await promote.getByRole("button",{name:"保存为长期记忆"}).click();
  await promote.getByRole("button",{name:"保存长期记忆"}).click();
  await promote.waitFor({state:"hidden"});
  const promoted = (await api("GET","/api/memories/library")).filter(row=>row.content===messages[0].text);
  assert.equal(promoted.length,1);
  assert.equal(JSON.parse(promoted[0].metadata).source_message_id,messages[0].id);
  records.push(promoted[0].id);
  for(const [i,m] of messages.entries()){
    if (i===0) continue;
    const metadata={source_message_id:m.id};
    if(i===2)metadata.relationship={kind:"person",subject:"周宁",label:"邀请协作",object:"许岚",directed:true,certainty:"confirmed",occurredAt:"2026-12-03"};
    const record=await api("POST","/api/memories",{content:m.text,category:i===2?"fact":"note",source:"manual",metadata:JSON.stringify(metadata),source_conversation_id:m.conversation});
    records.push(record.id);
  }
  for(const change of ["北桥采样 · 周宁将复核时间订在周三上午。","北桥采样 · 复核时间改为周四，补充浊度记录。","北桥采样 · 周四完成复核，水样和现场照片均已登记。"]){
    await api("PUT","/api/memories/"+records[0],{content:change});
  }
  await api("POST","/api/memories/relations",{source_memory_id:records[0],target_memory_id:records[1],label:"同一巡查路线的复核依据"});
  await api("POST","/api/memories/relations",{source_memory_id:records[2],target_memory_id:records[4],label:"访谈照片用于展签署名"});
  const snapshot=await api("GET","/api/memories/graph");
  assert.equal(snapshot.histories[records[0]].length,4);
  const source=await api("GET","/api/conversations/"+conversations[0]);
  assert.ok(source.messages?.some(m=>m.id===messages[0].id));
  await page.goto(front+"/memory");
  const graph=page.getByRole("region",{name:"记忆关系图",exact:true});
  const current=graph.getByRole("button",{name:/^记忆 北桥采样/});
  await current.waitFor();await current.click();
  await page.getByRole("link",{name:"定位来源消息"}).waitFor();
  await page.getByRole("button",{name:"同一巡查路线的复核依据 · 查看依据"}).waitFor();
  await page.screenshot({path:join(evidence,"long-memory-2d.png"),animations:"disabled"});
  await followSource(page,page.getByRole("link",{name:"定位来源消息"}),journalEntries[0]);
  await page.goto(front+"/memory");
  await current.click();
  await graph.getByRole("button",{name:"返回整体",exact:true}).click();
  await graph.getByRole("button",{name:"立体查看",exact:true}).click();
  const space=page.getByRole("region",{name:"记忆网络立体视图"});
  await page.waitForFunction(()=>document.querySelector('[data-space-phase="active"]'));
  const canvas=space.locator("svg.memory-space-canvas");await canvas.focus();await page.keyboard.press("ArrowRight");
  const version=space.locator('[data-version-id="'+records[0]+':3"]').first();
  await version.waitFor();await version.focus();await page.keyboard.press("Enter");
  const details=page.getByRole("dialog",{name:"记忆版本详情"});await details.waitFor();
  await details.getByText("北桥采样 · 复核时间改为周四，补充浊度记录。",{exact:true}).waitFor();
  await followSource(page,details.getByRole("link",{name:"定位来源消息"}),journalEntries[0]);
  await page.goto(front+"/memory");
  await graph.getByRole("button",{name:"立体查看",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-space-phase="active"]'));
  await version.focus();await page.keyboard.press("Enter");await details.waitFor();
  await page.keyboard.press("Escape");await details.waitFor({state:"hidden"});
  await graph.getByRole("button",{name:"返回整体",exact:true}).click();
  await graph.getByRole("button",{name:"适合画面",exact:true}).last().click();
  await page.screenshot({path:join(evidence,"long-memory-3d.png"),animations:"disabled"});

  await page.getByRole("tab",{name:"底层记忆",exact:true}).click();
  const journal=page.getByRole("region",{name:"底层记忆",exact:true});
  const search=journal.getByRole("textbox",{name:"搜索记忆记录"});await search.fill("周宁");
  const row=journal.getByRole("button",{name:/发送消息.*北桥采样/}).first();await row.waitFor();
  await page.screenshot({path:join(evidence,"memory.png"),animations:"disabled"});
  const collection=(await api("POST","/api/knowledge/collections",{name:"现场资料"})).collection;
  for(const [name,text] of [["采样规范.txt","现场采样需记录时间、地点和样本编号。样本复核后附上现场照片。"],["访谈说明.txt","访谈记录需由参与人确认引用并核对署名。"]]){
    const upload=await fetch(base+"/api/resources/ingest?"+new URLSearchParams({name}),{method:"POST",headers:{...headers,"Content-Type":"text/plain"},body:text});assert.ok(upload.ok);
    await api("POST","/api/knowledge/documents",{resource_id:(await upload.json()).id,location:{collection_id:collection.id,relative_path:"现场/"+name}});
  }
  await page.goto(front+"/knowledge");
  const collectionButton=page.getByRole("complementary",{name:"知识集合"}).getByRole("button",{name:/^现场资料/});await collectionButton.click();
  const field=page.getByRole("textbox",{name:"搜索知识内容"});await field.fill("采样");
  const hit=page.getByRole("button",{name:/采样规范.*正文摘录/});await hit.waitFor();
  await page.screenshot({path:join(evidence,"knowledge.png"),animations:"disabled"});
  await restartBackend();
  const reopened = (await api("GET","/api/memories/activity?recent=false")).entries;
  const sourceMessages = new Map();
  for (const id of conversations) {
    sourceMessages.set(id,(await api("GET","/api/conversations/"+id)).messages);
  }
  for (const entry of journalEntries) {
    const messages = sourceMessages.get(entry.conversation);
    assert.ok(messages.some(message=>message.id===entry.source && message.role===entry.role && message.content===entry.original));
    const copies = reopened.filter(row=>row.source_message_id===entry.source && row.id===entry.entry);
    assert.equal(copies.length,1);
    const latest = entry.versions?.[0];
    assert.equal(copies[0].content,latest?.content ?? entry.original);
    assert.equal(copies[0].revision_times.length,latest?.revision ?? 1);
    if (latest) {
      assert.deepEqual((await api("GET","/api/memories/activity/"+encodeURIComponent(entry.entry))).versions,entry.versions);
    }
  }
  const reopenedGraph = await api("GET","/api/memories/graph");
  assert.deepEqual(reopenedGraph.histories[records[0]],snapshot.histories[records[0]]);
  assert.deepEqual(reopenedGraph.current_version_ids[records[0]],snapshot.current_version_ids[records[0]]);
  await writeFile(join(evidence,"atlas-result.json"),JSON.stringify({
    status:"passed",finishedAt:new Date().toISOString(),backendRestart:{messages:journalEntries.length,preservedPromotedVersions:reopenedGraph.histories[records[0]].length},
    sources:conversations.length,streamedUserTurns:messages.length,streamedAssistantTurns:journalEntries.length-messages.length,
    checkedUserPersistenceBeforeStreamCompletion:messages.length,journalEntries:journalEntries.length,
    revisedJournalEntries:journalEntries.filter(entry=>entry.versions).map(entry=>({role:entry.role,entry:entry.entry,revisions:entry.versions.length})),
    journal2dLatestRevision:3,journal3dHistoricalRevision:2,sourceFocusCheckedInJournal3d:["user","assistant"],
    records:records.length,promotedViaUI:promoted[0].id,versions:snapshot.histories[records[0]].length,
    exactSource:messages[0].id,sourceFocusCheckedInLongMemory:["2d","3d"],keyboardVersionOpened:true,viewports:[1440,900]
  },null,2));
}
