// Run with desktop-widget-release.mjs --annotations on its private desktop.
// Only the model is simulated. The WebView, HTTP handlers and SQLite are real.
import assert from "node:assert/strict";
import {once} from "node:events";
import {readFile, realpath} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {DatabaseSync} from "node:sqlite";

const quote = "对应元素相乘再求和";
const secondQuote = "列向量";
const answer = [
  "点积的规则是 **" + quote + "**。",
  "📝 矩阵乘法中，取一行和一列，**" + quote + "**。",
  "右侧矩阵的每一列都可以看作一个 **" + secondQuote + "**。",
].join("\n\n");
const manual = "点积速记，先乘后加。";
const revised = "点积速记，逐项相乘后加总。";
const draft = "一列数按从上到下的顺序排列，矩阵中可取出这样的列。";
const instruction = "用两个数字举例";
const example = "例如，把 2 写在 3 的正上方，就得到一个两行一列的向量。";

function modelFixture(trace) {
  return createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {messages, stream, tools} = JSON.parse(Buffer.concat(chunks));
    const prompt = JSON.stringify(messages);
    const user = messages.filter(m => m.role === "user").at(-1)?.content;
    const isDraft = typeof user === "string" && user.includes('"quote"') && user.includes(secondQuote);
    const custom = isDraft && user.includes(instruction);
    const selection = isDraft && JSON.parse(user);
    trace.push({
      draft: isDraft, custom, stream: !!stream, tools: tools?.length ?? 0,
      localExcerpt: isDraft && messages.length===2 && selection.quote===secondQuote &&
        selection.context?.before?.includes("右侧矩阵") && !selection.context.before.includes("点积的规则"),
      selectionOnly: isDraft && messages.length === 2 && selection.quote === secondQuote &&
        selection.instruction === (custom ? instruction : "") && Object.keys(selection).length === 2,
      original: prompt.includes(manual), revision: prompt.includes(revised),
      includesOtherPassage: prompt.includes(quote), includesDraft: prompt.includes(draft),
    });
    const content = custom ? example : isDraft ? draft : !stream ? "{}" :
      String(user).includes("矩阵入门") ? answer : "好的。";
    const usage = {prompt_tokens: 42, completion_tokens: 20, total_tokens: 62};
    if (!stream) {
      const message = {role: "assistant", content};
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({id:"annotation-fixture", choices:[{index:0, message, finish_reason:"stop"}], usage}));
    } else {
      const choices = [{index:0, delta:{content}, finish_reason:"stop"}];
      res.writeHead(200, {"Content-Type":"text/event-stream"});
      res.end("data: " + JSON.stringify({choices}) + "\n\ndata: " +
        JSON.stringify({choices:[], usage}) + "\n\ndata: [DONE]\n\n");
    }
  });
}

async function privateDatabase(workspace, fixtureData) {
  const data = await realpath(fixtureData);
  assert.equal(dirname(data), dirname(await realpath(workspace)));
  assert(basename(dirname(data)).startsWith("yilian-widget-release-"));
  assert.equal(dirname(dirname(data)), await realpath(tmpdir()));
  const registry = JSON.parse(await readFile(join(data, "profile-registry.json"), "utf8"));
  const folder = registry.profiles[registry.active_profile_id].directory_name;
  const file = await realpath(join(data, "profiles", folder, "app.db"));
  assert.equal(dirname(dirname(dirname(file))), data);
  return new DatabaseSync(file, {readOnly:true});
}

export async function exerciseAnnotations({main, invoke, port, report, output, until, workspace, fixtureData}) {
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const token = await invoke(main, "get_control_session_token");
  const api = async (method, path, body) => {
    const r = await fetch("http://127.0.0.1:" + port + "/api/" + path, {
      method, redirect:"error", signal:AbortSignal.timeout(30000),
      headers:{"Content-Type":"application/json", "X-Yilian-Control-Session":token},
      body:body === undefined ? undefined : JSON.stringify(body),
    });
    assert(r.ok, method + " " + path + " HTTP " + r.status);
    return r.headers.get("content-type")?.includes("event-stream") ? r.text() : r.json();
  };
  const trace = report.annotations = [];
  const fixture = modelFixture(trace);
  const db = await privateDatabase(workspace, fixtureData);
  try {
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    const settings = await api("GET", "settings");
    await api("PUT", "settings", {...settings, model:{...settings.model, provider:"openai",
      name:"annotation-fixture", base_url:"http://127.0.0.1:" + fixture.address().port,
      api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY", api_key_ref:null}});
    await main.evaluate(() => sessionStorage.setItem("yilian.setup.deferred","true"));
    const {id} = await api("POST", "conversations", {title:"矩阵选段"});
    const {id:other} = await api("POST", "conversations", {title:"独立会话"});
    const chat = async (conversation_id, message) => {
      const start = trace.length;
      await api("POST", "chat", {conversation_id, workspace_mode:"auto", message});
      const request = trace.slice(start).find(t => t.stream);
      assert(request, "chat did not reach the model fixture");
      return request;
    };
    const load = async conversation => {
      await invoke(main, "desktop_window_open", {route:"/chat/" + conversation});
      await main.waitForURL("**/chat/" + conversation);
      await main.reload({waitUntil:"domcontentloaded"});
      await main.locator(".conversation-message-assistant .conversation-markdown").first().waitFor();
    };
    await chat(id, "请给我三句矩阵入门口诀，只要文字。");
    const path = "conversations/" + id;
    const turns = (await api("GET", path)).messages;
    const message = turns.find(m => m.role === "assistant" && m.content.includes(quote));
    assert(message);
    const notes = () => api("GET", path + "/annotations");
    const stored = () => db.prepare("SELECT id, body, memory_id FROM chat_annotations WHERE message_id=?").all(message.id);
    const govern = key => api("GET", "memories/" + key + "/governance");
    const library = () => api("GET", "memories/library");
    await load(id);
    const article = main.locator('article[data-message-id="' + message.id + '"]');
    const passage = article.locator(".conversation-markdown").first();
    const actions = main.locator(".chat-selection-actions");
    const dialog = main.getByRole("dialog", {name:/^(添加|编辑|删除)注释$/});
    const input = dialog.getByRole("textbox", {name:"注释内容", exact:true});
    const sync = dialog.getByRole("checkbox", {name:"同步到本对话记忆", exact:true});
    const button = (root, name) => root.getByRole("button", {name, exact:true});
    const select = async (index, text, command) => {
      await passage.scrollIntoViewIfNeeded();
      const value = await passage.evaluate((el,{text,index}) => {
        const content=el.textContent;
        const start=index===1?content.lastIndexOf(text):content.indexOf(text);
        if(start<0)throw Error("missing quote in "+el.innerHTML.slice(0,800));
        const range = document.createRange();
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        let prefix=0;
        while(walker.nextNode()){
          const node=walker.currentNode;
          const end=prefix+node.length;
          if(start>=prefix && start<end)range.setStart(node,start-prefix);
          if(start+text.length<=end){range.setEnd(node,start+text.length-prefix);break;}
          prefix=end;
        }
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return selection.toString();
      },{text,index});
      assert.equal(value, text);
      await button(actions, "引用选中内容追问").waitFor();
      if (index===1) await actions.screenshot({path:join(output,"selection.png"),animations:"disabled"});
      await button(actions, command).click();
      await input.waitFor();
      assert((await dialog.innerText()).includes(text));
    };
    const save = async () => {
      await button(dialog, "保存注释").click();
      await dialog.waitFor({state:"hidden"});
    };
    const expand = async () => {
      const toggle = button(article, "查看注释");
      await toggle.waitFor();
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      await article.locator(".message-annotation").first().waitFor();
    };
    const note = text => article.locator(".message-annotation").filter({hasText:text});
    const edit = async text => {
      await expand();
      await button(note(text), "编辑注释").click();
      assert.equal(await input.inputValue(), text);
    };
    const remove = async text => {
      await expand();
      await button(note(text), "删除注释").click();
      assert((await notes()).some(n => n.body === text));
      await button(main, "确认删除").click();
      await dialog.waitFor({state:"hidden"});
      await until("annotation deletion", async () => !(await notes()).some(n => n.body === text));
    };

    await select(1, quote, "写注释");
    assert.equal(await sync.isChecked(), false);
    assert(await button(dialog, "保存注释").isDisabled());
    await input.fill(manual);
    await save();
    const [first] = await notes();
    assert.equal(first.message_id, message.id);
    assert.equal(first.origin, "user");
    assert.equal(first.quote, quote);
    assert.equal(first.start, await article.locator(".conversation-markdown").evaluate((el, word) =>
      el.textContent.lastIndexOf(word), quote));
    assert.equal(first.end - first.start, quote.length);
    assert.equal(first.sync_memory, false);
    assert.equal(first.memory_id, null);
    assert.equal(stored()[0].body, manual);
    assert(!(await library()).some(m => m.content.includes(manual)));
    await main.reload({waitUntil:"domcontentloaded"});
    await expand();
    await button(note(manual), "定位原文").click();
    await until("highlight must target the second occurrence", () => passage.evaluate((el,quote) =>
      [...(CSS.highlights.get("chat-annotation-active") ?? [])].some(range => {
        const before=document.createRange();
        before.selectNodeContents(el);
        before.setEnd(range.startContainer,range.startOffset);
        return range.toString()===quote && before.toString().length===el.textContent.lastIndexOf(quote) &&
          el.textContent.lastIndexOf(quote)>el.textContent.indexOf(quote);
      }),quote));
    report.steps.push("重复词句选中第二处，手写注释默认仅保存到原消息，刷新后定位到同一处。");

    await select(2, secondQuote, "AI 注释");
    await until("AI draft", async () => await input.inputValue() === draft);
    const requests = trace.filter(r => r.draft);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].tools, 0);
    assert(requests[0].localExcerpt);
    assert(!requests[0].original && !requests[0].includesDraft);
    assert.equal(stored().length, 1);
    assert.equal(await sync.isChecked(), false);
    await dialog.screenshot({path:join(output, "annotation-draft.png"), animations:"disabled"});
    await save();
    const ai = (await notes()).find(n => n.body === draft);
    assert.equal(ai.origin, "ai");
    assert.equal(ai.quote, secondQuote);
    assert.equal(ai.sync_memory, false);
    await edit(draft);
    await dialog.getByRole("checkbox",{name:"结合附近原文"}).uncheck();
    await dialog.getByRole("textbox", {name:"注释要求"}).fill(instruction);
    await button(dialog, "生成 AI 注释").click();
    await dialog.getByText(example, {exact:true}).waitFor();
    const custom = trace.filter(r => r.custom);
    assert.equal(custom.length, 1);
    assert(custom[0].selectionOnly && !custom[0].includesDraft && !custom[0].original && !custom[0].includesOtherPassage);
    assert.equal(await input.inputValue(), draft);
    await button(dialog, "追加到末尾").click();
    assert.equal(await input.inputValue(), draft + "\n" + example);
    await main.keyboard.press("Escape");
    await button(dialog, "放弃修改").click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(stored().find(n => n.id === ai.id).body, draft);
    assert.deepEqual((await api("GET", path)).messages.map(m => m.id), turns.map(m => m.id));
    assert.equal(stored().length, 2);
    report.steps.push("模拟模型按选段和要求生成草稿，追加内容可放弃，确认前不写库，聊天记录没有新增回合。");

    await edit(manual);
    await sync.check();
    await save();
    const linked = (await notes()).find(n => n.id === first.id);
    const key = linked.memory_id;
    assert(key && linked.sync_memory);
    assert.equal(stored().find(n => n.id === first.id).memory_id, key);
    const before = await govern(key);
    assert.equal(before.scope, "conversation:" + id);
    assert((await api("GET", "memories/" + key)).content.includes(manual));
    await edit(manual);
    assert(await sync.isChecked());
    await input.fill(revised);
    await save();
    const updated = (await notes()).find(n => n.id === first.id);
    assert.equal(updated.memory_id, key);
    assert(updated.revision > linked.revision);
    const after = await govern(key);
    assert(after.revision > before.revision);
    const active = (await library()).filter(m => m.content.includes("点积速记"));
    assert.equal(active.length, 1);
    assert(active[0].content.includes(revised));
    await expand();
    const link = note(revised).getByRole("link", {name:"已同步到本对话记忆"});
    assert.equal(new URL(await link.getAttribute("href"), main.url()).searchParams.get("record"), key);
    await main.getByText("注释已保存，已同步到本对话记忆",{exact:true}).first().waitFor({state:"hidden",timeout:7000});
    await article.screenshot({path:join(output, "annotations.png"), animations:"disabled"});
    const query = "点积速记";
    const here = await chat(id, query);
    assert(here.revision && !here.original && !here.includesDraft,
      "the current conversation must receive only the synced revision");
    const there = await chat(other, query);
    assert(!there.revision && !there.original);
    assert.deepEqual(await api("GET", "conversations/" + other + "/annotations"), []);
    const draftCount = trace.filter(t => t.draft).length;
    await assert.rejects(api("POST", "conversations/" + other + "/annotations/draft",
      {message_id:message.id, quote:secondQuote}), /HTTP 404/);
    assert.equal(trace.filter(t => t.draft).length, draftCount);
    await load(other);
    assert.equal(await main.locator(".message-annotations").count(), 0);
    assert.equal(await main.evaluate(() => CSS.highlights.get("chat-annotation")?.size ?? 0), 0);
    report.steps.push("同步和修订沿用同一条会话记忆，下一轮只收到新版本，其他会话没有注释或该记忆。");

    await api("POST", "memories/" + key + "/withdraw", {expected_revision:after.revision, reason:"注释回归测试"});
    const detached = (await notes()).find(n => n.id === first.id);
    assert(!detached.sync_memory && detached.memory_id === null);
    assert.equal(detached.body, revised);
    await assert.rejects(api("PUT", path + "/annotations/" + first.id,
      {expected_revision:updated.revision, origin:"user", body:manual, sync_memory:true}), /HTTP 409/);
    const withdrawn = await chat(id, query);
    assert(!withdrawn.revision && !withdrawn.original);
    await load(id);
    await edit(revised);
    assert.equal(await sync.isChecked(), false);
    await sync.check();
    await save();
    const relinked = (await notes()).find(n => n.id === first.id);
    assert(relinked.sync_memory && relinked.memory_id === key);
    await edit(revised);
    await sync.uncheck();
    await save();
    assert.equal((await govern(relinked.memory_id)).status, "withdrawn");
    await remove(revised);
    await edit(draft);
    await sync.check();
    await save();
    const syncedAi = (await notes()).find(n => n.id === ai.id);
    assert(syncedAi.sync_memory && syncedAi.memory_id);
    await remove(draft);
    assert.equal((await govern(syncedAi.memory_id)).status, "withdrawn");
    assert.deepEqual(await notes(), []);
    assert.equal(stored().length, 0);
    await main.reload({waitUntil:"domcontentloaded"});
    await passage.waitFor();
    assert.equal(await article.locator(".message-annotations").count(), 0);
    assert.equal((await api("GET", path)).messages.find(m => m.id === message.id).content, message.content);
    report.steps.push("记忆库撤回后保留本地注释，关闭同步与删除注释都会撤回关联记忆，原消息保持不变。");
    const persistent = await api("POST",path+"/annotations",{
      message_id:first.message_id,start:first.start,end:first.end,quote:first.quote,
      body:"重新启动客户端后仍能定位到第二处。",origin:"user",sync_memory:false
    });
    return {id,body:persistent.body};
  } finally {
    db.close();
    fixture.closeAllConnections();
    fixture.close();
  }
}
