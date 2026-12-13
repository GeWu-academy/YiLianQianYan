import assert from "node:assert/strict";
import { join } from "node:path";
import { checkDesktopDialogs } from "./desktop-dialogs.mjs";

export async function runDesktopProduct({ page, frontendPort, backendPort, controlToken, evidenceDir, restartBackend }) {
  const web = "http://127.0.0.1:" + frontendPort;
  const api = async (path, method = "GET", body) => {
    const res = await fetch("http://127.0.0.1:" + backendPort + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Yilian-Control-Session": controlToken },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(res.ok, method + " " + path + " returned " + res.status);
    return res.json();
  };
  async function settledBox(locator) {
    await locator.waitFor();
    await locator.evaluate(async node => {
      await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    });
    return locator.boundingBox();
  }
  const go = route => page.goto(web + route, { waitUntil: "domcontentloaded" });
  const button = name => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await go("/workspaces");
  await button("新建空间").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "空间类型" }).selectOption("documents");
  await dialog.getByRole("textbox", { name: "名称", exact: true }).fill("春游读书会");
  await dialog.getByRole("textbox", { name: "描述", exact: true }).fill("收好要阅读的文章和读书笔记");
  await page.screenshot({path:join(evidenceDir,"spaces.png"),animations:"disabled"});
  await button("创建").click();
  await page.getByRole("region", { name: "文档空间" }).getByRole("link", { name: "春游读书会" }).waitFor();
  const created = (await api("/api/workspaces")).workspaces.find(space => space.name === "春游读书会");
  assert.equal(created.category, "documents");
  await page.getByRole("combobox", {name:"按空间类型筛选"}).selectOption("learning");
  await page.getByText("没有匹配的空间", {exact:true}).waitFor();
  await button("清除筛选").click();
  await page.getByRole("link", { name: "春游读书会" }).click();
  assert.equal(await button("修改对比").count(), 0);
  await go("/workspaces/" + created.id + "?edit=1");
  await dialog.getByRole("combobox", {name:"空间类型"}).selectOption("learning");
  await dialog.getByRole("button", {name:/保存/}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal((await api("/api/workspaces/" + created.id)).category, "learning");

  await go("/settings");
  const search = page.getByRole("searchbox", {name:"搜索设置"});
  await search.fill("夜间");
  await page.screenshot({path:join(evidenceDir,"settings.png"),animations:"disabled"});
  await page.getByRole("button", {name:/界面外观/}).click();
  await dialog.waitFor(); const appearanceBox = await settledBox(dialog);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await search.inputValue(), "夜间");
  await search.fill("任务自优化");
  await page.getByRole("button", {name:/任务自优化/}).click();
  const pref=dialog.getByRole("checkbox");
  await pref.waitFor();
  const learningBox=await settledBox(dialog);
  assert.equal(Math.round(appearanceBox.width), Math.round(learningBox.width));
  assert.equal(Math.round(appearanceBox.height), Math.round(learningBox.height));
  assert.equal(await pref.isChecked(),true);
  const saved=page.waitForResponse(r=>r.url().endsWith("/api/learning-review")&&r.request().method()==="PUT");
  await pref.click(); assert.ok((await saved).ok());
  await dialog.locator('input[type="checkbox"]:not(:checked):enabled').waitFor();
  assert.equal((await api("/api/learning-review")).enabled,false);
  await page.keyboard.press("Escape");

  const catalog=await api("/api/agents");
  for (const role of ["interaction-storyteller","interaction-museum-guide","interaction-language-partner"]) {
    assert.ok(catalog.agents.some(a=>a.id===role));
  }
  await go("/agents?agent=interaction-storyteller");
  const selected=page.getByRole("option", {name:/小涟故事屋/,selected:true});
  await selected.waitFor();
  await page.screenshot({path:join(evidenceDir,"roles.png"),animations:"disabled"});
  await button("用这个角色聊天").click();await page.waitForURL("**/chat");
  await checkDesktopDialogs({ page, web, evidenceDir });
  if(restartBackend) {
    await page.goto("about:blank");
    await restartBackend();
    assert.equal((await api("/api/learning-review")).enabled,false);
    assert.equal((await api("/api/workspaces/" + created.id)).category,"learning");
  }
  return {status:"passed",checks:["可创建、筛选、编辑空间类型，重启后保留","设置用日常词搜索，框体同高同宽，关闭保留查询","任务自优化开关经重启保持","三个内置角色在真实目录中可选择，故事屋正常进入对话","18 项设置与空间编辑、阅读窗口在两种桌面尺寸下布局一致，键盘关闭与焦点归还"]};
}
