import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import { createServer } from "node:http";

export async function runInteractiveReplies({ page, frontendPort, backendPort, controlToken, evidenceDir }) {
  const origin = "http://127.0.0.1:" + frontendPort;
  const base = "http://127.0.0.1:" + backendPort;
  const headers = { "Content-Type": "application/json", "X-Yilian-Control-Session": controlToken };
  const checks = [];
  const body = '<button onclick="this.textContent=\'已互动\'">互动</button>';
  let answer = "";
  let canvasRequests = 0;
  page.on("request", req => { if (new URL(req.url()).pathname === "/api/message-canvas") canvasRequests++; });
  const api = async (method, path, data) => {
    const res = await fetch(base + path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
    assert.ok(res.ok, method + " " + path + " " + res.status + " " + (res.ok ? "" : await res.text()));
    return res.json();
  };
  const site = createServer(async (req, res) => {
    if (req.url === "/example") { res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}); res.end(body); return; }
    if (req.method === "GET") { res.writeHead(200, {"Content-Type":"application/json"}); res.end(JSON.stringify({data:[{id:"reply-preview"}]})); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (!JSON.parse(Buffer.concat(chunks)).stream) {
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({id:"local-preview",choices:[{index:0,message:{role:"assistant",content:"pong"},finish_reason:"stop"}]})); return;
    }
    res.writeHead(200, {"Content-Type":"text/event-stream"});
    for (const part of [answer.slice(0, 12), answer.slice(12)]) {
      res.write("data: " + JSON.stringify({id:"local-preview",choices:[{index:0,delta:{content:part},finish_reason:null}]}) + "\n\n");
      await new Promise(resolve => setTimeout(resolve, 180));
    }
    res.end('data: {"id":"local-preview","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(done => site.listen(0,"127.0.0.1",done));
  try {
    const shared = "http://127.0.0.1:" + site.address().port;
    await page.goto(origin + "/chat", {waitUntil:"domcontentloaded"});
    const input = page.getByRole("textbox", {name:"聊天输入",exact:true});
    const missing = page.getByRole("button", {name:"前往模型设置"});
    await missing.waitFor();
    await input.fill("请预览我的演示材料");
    await page.locator('input[type=file]').first().setInputFiles({name:"draft.html",mimeType:"text/html",buffer:Buffer.from(body)});
    const attachment = page.getByRole("button", { name:"预览附件 draft.html" });
    await page.waitForFunction(() => !document.querySelector('[aria-label="预览附件 draft.html"]')?.disabled);
    await page.getByRole("button",{name:"发送消息",exact:true}).click();
    await page.getByText("发送未完成，附件已保留").waitFor();
    await missing.click(); await input.waitFor({state:"detached"});
    await page.goBack(); await input.waitFor();
    assert.equal(await input.inputValue(),"请预览我的演示材料");
    await attachment.click();
    const localFrame = page.frameLocator('[role=dialog] iframe');
    async function interactWithFrame() {
      const target = localFrame.getByRole("button",{name:"互动"});
      await target.waitFor();
      await page.getByRole("dialog").evaluate(panel => Promise.allSettled(panel.getAnimations().map(animation=>animation.finished)));
      await target.focus();
      await target.press("Enter");
      await localFrame.getByRole("button",{name:"已互动"}).waitFor();
    }
    await interactWithFrame();
    await page.getByRole("button",{name:"查看源码"}).click();
    await page.getByRole("dialog").getByText(/onclick=/).waitFor();
    await page.getByRole("button",{name:"关闭draft.html"}).click();
    checks.push("缺模型转到设置并返回，草稿文字和附件都保留；离线 HTML 附件可执行交互、切换源码");

    const assetsPage = await page.context().browser().newPage();
    await assetsPage.setContent("<p>交互式预览 PDF 测试</p>");
    const pdf = await assetsPage.pdf();
    // A 64×64 VP8 WebM of alternating colors, generated with a canvas recording.
    const video = await readFile(new URL("./fixtures/interactive-reply.webm",import.meta.url));
    await assetsPage.close();
    const conversation = await api("POST","/api/conversations",{title:"交互预览验收",use_default_workspace:true});
    const blocks = [];
    for (const [name,mime,bytes] of [
      ["项目周报.pdf","application/pdf",pdf],["操作演示.webm","video/webm",video],
      ["会议纪要.rtf","application/rtf",Buffer.from("{\\rtf1\\ansi Readable document preview}")],
    ]) {
      const res = await fetch(base + "/api/resources/ingest?name=" + encodeURIComponent(name),{method:"POST",headers:{...headers,"Content-Type":mime},body:bytes});
      assert.ok(res.ok, "ingest " + name + " " + res.status);
      const resource = await res.json();
      await api("POST","/api/resource-bindings",{target:{kind:"conversation",conversation_id:conversation.id},resource_ids:[resource.id]});
      blocks.push({type:"file",id:"file"+blocks.length,resource_id:resource.id});
    }
    const fence = String.fromCharCode(96).repeat(3);
    answer = "本周交付包含项目周报、操作演示和会议纪要。可以先浏览在线演示，或运行下方的离线示例。\n\n[在线演示](" + shared + "/example)\n\n" + fence + "html\n" + body + "\n" + fence + "\n\n" + fence + "yilian-rich\n" + JSON.stringify({schema_version:1,blocks}) + "\n" + fence;
    const model = await api("POST","/api/llm/models",{provider:"deepseek",label:"测试回环服务",model:"reply-preview",
      base_url:shared + "/v1",api_format:"openai",api_key:"loopback-only",temperature:0,max_tokens:2048,invoke_timeout_ms:15000});
    await api("POST","/api/llm/models/"+model.id+"/verify");await api("POST","/api/llm/models/"+model.id+"/activate");
    await page.goto(origin+"/chat/"+conversation.id,{waitUntil:"domcontentloaded"});
    await input.fill("请展示网页和资料");await page.getByRole("button",{name:"发送消息",exact:true}).click();
    await page.getByRole("button",{name:"运行网页"}).click();
    await interactWithFrame();
    await page.screenshot({path:join(evidenceDir,"interactive-offline.png"),animations:"disabled"});
    await page.getByRole("button",{name:"关闭离线网页"}).click();
    await page.getByRole("link",{name:"在线演示"}).click();
    await interactWithFrame();
    await page.getByRole("button",{name:/关闭预览网页/}).click();
    checks.push("真实对话发送，经本地 SSE 协议服务返回回答，直接操作离线代码块和跨源 HTTP 网页");
    for (const name of ["项目周报.pdf","会议纪要.rtf","操作演示.webm"]) {
      await page.getByRole("button",{name:"预览附件 "+name,exact:true}).click();
      if(name.endsWith(".pdf")) {
        const frame = page.locator('[role=dialog] iframe');await frame.waitFor();
        assert.equal(await page.evaluate(async href => (await (await fetch(href)).text()).slice(0,4), await frame.getAttribute("src")),"%PDF");
      } else if(name.endsWith(".rtf")) { await page.getByRole("dialog").getByText("Readable document preview",{exact:true}).waitFor(); }
      else {
        const player = page.locator("[role=dialog] video");await player.waitFor();
        await player.evaluate(async el => {el.muted=true;await el.play();});
        await page.waitForFunction(() => document.querySelector("[role=dialog] video")?.currentTime > 0);
        assert.equal(await player.evaluate(el=>el.controls),true);
      }
      await page.getByRole("button",{name:"关闭"+name,exact:true}).click();
    }
    checks.push("回答内引用真实绑定资源，PDF 原始字节、RTF 解析正文、视频播放时钟与控件均可验证");
    await page.screenshot({path:join(evidenceDir,"interactive-reply.png"),animations:"disabled"});
    const history = await api("GET","/api/conversations/history");
    assert.ok(history.conversations.some(item=>item.id===conversation.id));
    assert.ok(history.conversations.every(item=>!("nodes" in item)&&!("messages" in item)));
    assert.equal(canvasRequests,0);
    checks.push("包含真实消息的聊天与草稿路线均未请求整图，轻量历史不含正文");
    return {status:"passed",checks,provider:"deterministic loopback OpenAI-compatible fixture",service:"real isolated backend",browser:"Edge"};
  } finally {site.closeAllConnections(); await new Promise(done=>site.close(done));}
}
