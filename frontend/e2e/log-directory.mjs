import assert from "node:assert/strict";
import { join } from "node:path";

export async function runLogDirectory({ page, frontendPort, backendPort, controlToken, evidenceDir }) {
  const base = "http://127.0.0.1:"+backendPort;
  const headers = {"Content-Type":"application/json","X-Yilian-Control-Session":controlToken};
  async function api(path, body) {
    const res = await fetch(base+path,{headers,method:body ? "POST" : "GET",body:body && JSON.stringify(body)});
    assert.ok(res.ok, path + " " + res.status);
    return res.json();
  }
  await api("/api/conversations",{title:"private fixture title"});
  const actions = await api("/api/logs?module=chat&severity=info&q=conversations");
  assert.ok(actions.entries.some(item => item.message.includes("POST /api/conversations")));
  assert.ok(!JSON.stringify(actions.entries).includes("private fixture title"));
  await page.goto("http://127.0.0.1:"+frontendPort+"/logs",{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"暂停",exact:true}).click();
  await api("/api/logs",{source:"tool",level:"tool",message:"older exact match"});
  for(let i=0;i<51;i++){
    await Promise.all(Array.from({length:10},()=>api("/api/logs",{source:"tool",level:"info",message:"recent result"})));
  }
  const searched = await api("/api/logs?module=tools&severity=info&q=older&count=1");
  assert.equal(searched.total,1);
  assert.equal(searched.entries[0].level,"tool");
  assert.equal(searched.entries[0].severity,"info");
  await page.getByRole("button",{name:/模块目录/}).click();
  await page.getByRole("textbox",{name:"检索模块"}).fill("工具");
  await page.getByRole("button",{name:/工具执行 ·/}).click();
  await page.getByRole("textbox",{name:"搜索日志"}).fill("older");
  const result = page.getByRole("button",{name:/查看 INFO 日志：older exact match/});
  await result.click();
  const dialog = page.getByRole("dialog",{name:"日志详情"});
  await dialog.getByText("工具执行",{exact:true}).waitFor();
  await page.screenshot({path:join(evidenceDir,"log-details.png"),animations:"disabled"});
  await page.getByRole("button",{name:"关闭日志详情"}).click();
  await page.getByRole("textbox",{name:"搜索日志"}).fill("unrecorded example");
  await page.getByText("没有符合条件的日志",{exact:true}).waitFor();
  await page.getByRole("tab",{name:"工具执行"}).click();
  await page.getByText("暂无工具报错",{exact:true}).waitFor();
  return { status:"passed",checks:["真实会话创建只记录模块和 HTTP 模板，无会话标题","510 条新记录之后可以搜索更早记录，历史 tool 级别归入 info","暂停自动刷新后仍能检索模块和消息，打开详情，查看无匹配和无工具报错状态"] };
}
