import assert from "node:assert/strict";
import { join } from "node:path";

export async function runDesktopShellBrowser({ page, frontendPort, backendPort, controlToken, evidenceDir }) {
  const web = "http://127.0.0.1:" + frontendPort;
  const home = page.getByRole("heading", { name: "桌面管理台", exact: true });
  const bar = page.getByRole("navigation", { name: "桌面任务栏" });
  const apps = bar.getByRole("button", { name: "应用", exact: true });
  const desktop = bar.getByRole("button", { name: "显示管理台" });
  const windowList = bar.getByRole("button", { name: "窗口列表" });
  const launcher = page.getByRole("dialog", { name: "应用启动器" });
  const search = launcher.getByRole("searchbox", { name: "搜索应用" });
  const shot = name => page.screenshot({ path: join(evidenceDir, name + ".png"), animations: "disabled" });
  const results = [];
  const check = label => results.push(label);
  const focusOn = locator => locator.evaluate(el => document.activeElement === el);
  async function keyboardFocus(locator) {
    await locator.focus();
    assert.ok(await focusOn(locator));
  }
  await page.goto(web + "/", { waitUntil: "domcontentloaded" });
  await home.waitFor();
  assert.equal(new URL(page.url()).pathname, "/desktop");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("yilian.setup.deferred")), null);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.ok(await page.title());
  await apps.waitFor();
  await shot("desktop-1440");
  check("干净资料从根路径进入桌面管理台，无需跳过向导");
  await keyboardFocus(apps);
  await page.keyboard.press("Enter");
  await search.waitFor();
  assert.ok(await focusOn(search));
  await search.fill("没有这种应用");
  await launcher.getByRole("status").getByText("没有找到匹配的应用").waitFor();
  await page.keyboard.press("Alt+3");
  assert.equal(new URL(page.url()).pathname, "/desktop");
  await page.keyboard.press("Escape");
  await launcher.waitFor({state:"hidden"});
  assert.ok(await focusOn(apps));
  await page.keyboard.press("Enter");
  await search.fill("帮助");
  await shot("launcher-search");
  await launcher.getByRole("button", {name:"用户手册", exact:true}).click();
  await page.getByRole("heading", { name:"用户手册", level:1 }).waitFor();
  await page.getByRole("navigation", {name:"手册目录"}).getByRole("link",{name:"打开与切换工作窗口"}).click();
  await page.getByRole("heading", {name:"打开与切换工作窗口", level:2}).waitFor();
  await shot("manual-windows");
  check("启动器键盘焦点、无匹配反馈、Esc 归还焦点、按关键词打开手册章节");
  await desktop.click();
  await home.waitFor();
  await page.keyboard.press("Alt+3");
  await page.getByRole("heading", {name:"空间", level:1}).waitFor();
  await keyboardFocus(windowList);
  await page.keyboard.press("Control+,");
  await page.getByRole("searchbox", {name:"搜索设置"}).waitFor();
  await windowList.click();
  const manager = page.getByRole("dialog", {name:"窗口管理"});
  await manager.getByRole("button", {name:"空间",exact:true}).click();
  await page.getByRole("heading", {name:"空间", level:1}).waitFor();
  await windowList.click();
  await manager.getByRole("button", {name:"关闭空间",exact:true}).click();
  await home.waitFor();
  await manager.getByRole("button", {name:"关闭空间",exact:true}).waitFor({state:"hidden"});
  await page.keyboard.press("Escape");
  await manager.waitFor({state:"hidden"});
  check("Alt+3 与 Ctrl+, 打开对应页面；窗口列表可切换、关闭当前工作并返回管理台");
  await bar.getByRole("button", {name:"切换到用户手册"}).click();
  await page.getByRole("heading", {name:"打开与切换工作窗口", level:2}).waitFor();
  check("浏览器任务栏恢复手册最后阅读的章节");
  await desktop.click();
  await home.waitFor();
  const routes = [
    ["Alt+1", "/chat", page.getByRole("textbox", {name:"聊天输入", exact:true})],
    ["Alt+2", "/connectors", page.getByRole("button", {name:"新建画布", exact:true})],
    ["Alt+4", "/capabilities", page.getByRole("heading", {name:"能力", level:1})],
  ];
  for (const [keys, route, content] of routes) {
    await keyboardFocus(windowList);
    await page.keyboard.press(keys);
    await page.waitForURL(web + route);
    await content.waitFor();
  }
  await keyboardFocus(windowList);
  await page.keyboard.press("Control+k");
  const commands = page.getByRole("dialog", {name:"全局命令中心"});
  const commandSearch = commands.getByRole("combobox");
  await commandSearch.fill("记忆");
  await commandSearch.press("Enter");
  await page.waitForURL(web + "/memory");
  await page.getByRole("heading", {name:"记忆", level:1}).waitFor();
  await commands.waitFor({state:"hidden"});
  await desktop.click();
  await home.waitFor();
  check("Alt+1、Alt+2、Alt+4 和 Ctrl+K 搜索可打开对话、画布、能力、记忆");
  for (const width of [800, 390]) {
    await page.setViewportSize({width, height: width === 800 ? 600 : 844});
    await apps.click();
    await launcher.waitFor();
    const rect = await launcher.boundingBox();
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot("launcher-" + width);
    await page.keyboard.press("Escape");
  }
  check("800×600 和 390×844 的启动器、页面没有横向溢出");
  await apps.click();
  await search.fill("帮助");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name:"用户手册", level:1 }).waitFor();
  await launcher.waitFor({state:"hidden", timeout:3000});
  await page.getByRole("navigation", {name:"手册目录"}).getByRole("link",{name:"打开与切换工作窗口"}).click();
  await page.getByRole("heading", {name:"打开与切换工作窗口", level:2}).waitFor();
  check("按 Enter 打开首个结果后可直接操作目标页面");
  await desktop.click();
  await home.waitFor();
  await page.setViewportSize({width:1366,height:768});
  const name = "桌面文件草稿.txt";
  const text = "桌面送到聊天的原文，等待确认。";
  const transfer = await page.evaluateHandle(({name, text}) => {
    const data = new DataTransfer();
    data.items.add(new File([text], name, {type:"text/plain"}));
    return data;
  }, {name, text});
  const upload = page.waitForResponse(response => new URL(response.url()).pathname === "/api/resources/ingest" && response.request().method() === "POST");
  const sent = [];
  const onRequest = request => {
    if (new URL(request.url()).pathname === "/api/chat" && request.method() === "POST") sent.push(request.url());
  };
  page.on("request", onRequest);
  try {
    const surface = page.getByRole("main", {name:"桌面管理台"});
    await surface.dispatchEvent("dragenter", {dataTransfer:transfer});
    await page.getByText("松开文件，带入对话", {exact:true}).waitFor();
    await surface.dispatchEvent("drop", {dataTransfer:transfer});
    const response = await upload;
    assert.ok(response.ok());
    const resource = await response.json();
    const dialog = page.getByRole("dialog", {name:"带文件聊天"});
    await dialog.getByRole("button", {name:"打开聊天草稿"}).click();
    await page.waitForURL(/\/chat\/[^/]+$/);
    const draft = page.getByRole("region", {name:"待发送附件"});
    await draft.getByRole("button", {name:"预览附件 " + name, exact:true}).waitFor();
    await shot("desktop-file-draft");
    const api = "http://127.0.0.1:" + backendPort;
    const headers = {"X-Yilian-Control-Session":controlToken};
    const bytes = await fetch(api + "/api/resources/" + resource.id + "/content", {headers});
    assert.ok(bytes.ok);
    assert.equal(await bytes.text(), text);
    const record = await fetch(api + "/api/conversations/" + new URL(page.url()).pathname.split("/").at(-1), {headers});
    assert.ok(record.ok);
    assert.deepEqual((await record.json()).messages, []);
    assert.equal(await page.evaluate(() => Boolean(history.state?.usr?.desktopFileDraft)), false);
    await draft.getByRole("button", {name:"移除 " + name, exact:true}).click();
    const preview = page.getByRole("button", {name:"预览附件 " + name, exact:true});
    await preview.waitFor({state:"hidden"});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("textbox", {name:"聊天输入", exact:true}).waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(await page.evaluate(() => Boolean(history.state?.usr?.desktopFileDraft)), false);
    check("移除交接附件后刷新对话，已消费的文件不会再次加入草稿");
    assert.deepEqual(sent, []);
    check("桌面文件拖放经确认进入待发送附件，原文可从后端核对，聊天记录为空且没有自动发送请求");
  } finally {
    page.off("request", onRequest);
    await transfer.dispose();
  }
  return {status:"passed", title:await page.title(), checks:results};
}
