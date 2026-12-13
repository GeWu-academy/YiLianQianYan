// Run with node e2e/desktop-menu-session.mjs [Vite preview port].
// Delayed IPC is controlled here so the test never invokes an Explorer command.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    let next = 0;
    const callbacks = new Map();
    const requests = window.requests = [];
    const pending = new Map();
    window.respond = (session, label) => {
      const { resolve, reject } = pending.get(session);
      pending.delete(session);
      if (label) resolve({ session, items: [
        { index: 5, label: "粘贴", enabled: false },
        { index: 11, label, enabled: true },
      ] });
      else reject("Explorer unavailable");
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "desktop-widget" } },
      transformCallback(fn) { callbacks.set(++next, fn); return next; },
      unregisterCallback(id) { callbacks.delete(id); },
      async invoke(cmd, args) {
        if (cmd.startsWith("plugin:event|")) return ++next;
        if (cmd === "desktop_workbench_regions" || cmd === "desktop_workbench_edit") return;
        if (cmd === "desktop_shortcuts") return [];
        if (cmd === "desktop_workbench_monitors") return { visible:true, open:true, monitors:[] };
        if (cmd === "desktop_workbench_request" && args.operation === "snapshot") return {
          scope: "menu", revision: 1, low_memory: false,
          layout: { version: 3, pages: [{ id: "p", name: "日常", groups: [], cards: [] }] },
          catalog: { conversations: [], workspaces: [], approvals: [], folders: [], covers: [] },
        };
        if (cmd === "desktop_shell_menu_open") {
          const session = "s" + (requests.filter(r => r.cmd === cmd).length + 1);
          requests.push({ cmd, ...args, session });
          return new Promise((resolve, reject) => pending.set(session, { resolve, reject }));
        }
        if (cmd.startsWith("desktop_shell_menu_")) { requests.push({ cmd, ...args }); return; }
        throw Error(cmd);
      },
    };
  });
  await page.goto("http://127.0.0.1:" + Number(process.argv[2] || 4173) + "/floating/desktop-widget");
  const root = page.locator(".dw-menu-root");
  const system = root.getByRole("menuitem", { name: "Windows 桌面", exact: true });
  const commands = page.locator(".dw-shell-section");
  const open = async (x, session) => {
    await page.locator(".dw-workbench").evaluate((board, clientX) => {
      board.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX, clientY: 200 }));
    }, x);
    await root.waitFor();
    // Enumeration must start before moving the mouse to the system branch.
    await page.waitForFunction(id => window.requests.some(r => r.session === id), session);
    assert.equal(await commands.count(), 0);
  };
  const respond = (id, label) => page.evaluate(([s, text]) => window.respond(s, text), [id, label]);
  const calls = () => page.evaluate(() => window.requests.map(r => [r.cmd.replace("desktop_shell_menu_", ""), r.session, r.index]));
  await open(180, "s1");
  await page.keyboard.press("Escape");
  await root.waitFor({state:"hidden"});
  await open(240, "s2");
  await respond("s2", "刷新");
  await respond("s1", "已失效");
  await system.focus();
  await page.keyboard.press("ArrowRight");
  const refresh = commands.getByRole("menuitem", { name: "刷新", exact: true });
  await refresh.waitFor();
  assert.ok(await refresh.evaluate(el => el === document.activeElement));
  assert.ok(await commands.getByText("粘贴").evaluate(el => el.closest("button").disabled));
  await page.keyboard.press("ArrowLeft");
  await commands.waitFor({state:"hidden"});
  await system.click();
  await refresh.click();
  await root.waitFor({state:"hidden"});
  assert.deepEqual(await calls(), [
    ["open", "s1", undefined], ["open", "s2", undefined],
    ["close", "s1", undefined], ["select", "s2", 11],
  ]);

  await open(300, "s3");
  await system.click();
  await commands.getByRole("status").waitFor();
  await respond("s3", null);
  await commands.getByRole("status").waitFor({state:"hidden"});
  await commands.getByRole("menuitem", { name: "完整系统菜单" }).click();
  assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), {
    cmd:"desktop_shell_menu_native", x:300, y:200,
  });
  await open(300, "s4");
  await respond("s4", "刷新");
  await system.hover();
  await refresh.waitFor();
  await page.keyboard.press("Tab");
  await root.waitFor({state:"hidden"});
  await page.waitForFunction(() => window.requests.at(-1).cmd === "desktop_shell_menu_close");
  assert.deepEqual((await calls()).slice(-2), [["open","s4",undefined],["close","s4",undefined]]);
  const beforeCreation = await calls();
  await page.getByRole("button", { name:"编辑模式", exact:true }).click();
  await page.getByRole("button", { name:"添加组件", exact:true }).click();
  await page.getByRole("menu", { name:"添加组件", exact:true }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await root.waitFor({state:"hidden"});
  assert.deepEqual(await calls(), beforeCreation, "the add-widget button does not need an Explorer menu");
  assert.deepEqual(errors, []);
  console.log("PASS: prefetch, late reply, focus, reuse, selection, native fallback, disposal, creation");
} finally {
  await browser.close();
}
