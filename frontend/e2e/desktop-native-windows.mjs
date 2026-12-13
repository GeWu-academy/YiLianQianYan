import assert from "node:assert/strict";

export async function exerciseNativeWindows({ host, invoke, until, done, probe, recordWindow }) {
  const { main, context, api } = host;
  const prefs = await api("GET", "/api/system/preferences");
  await api("PUT", "/api/system/preferences", { ...prefs, setup_completed: true });
  await main.goto(new URL("/desktop", main.url()).href, { waitUntil: "domcontentloaded" });

  const open = (view, route, state) => invoke(view, "desktop_window_open", { route, state });
  const control = (id, action) => invoke(main, "desktop_window_control", { moduleId: id, action });
  const list = () => invoke(main, "desktop_windows_list");
  const pageByLabel = label => until(async () => {
    for (const page of context.pages()) {
      const actual = await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label).catch(() => null);
      if (actual === label) return page;
    }
  }, label);
  const hwnd = title => until(async () => {
    const rows = await probe(title);
    assert.equal(rows.length, 1);
    return rows[0];
  }, title);
  const stateOf = (page, key) => page.evaluate(key => window.history.state?.usr?.[key], key);
  const watchVoice = (page, event) => page.evaluate(async event => {
    const { invoke, transformCallback } = window.__TAURI_INTERNALS__;
    window.fixtureVoiceEvents ??= {};
    window.fixtureVoiceEvents[event] = [];
    await invoke("plugin:event|listen", {
      event, target: { kind: "Any" },
      handler: transformCallback(({ payload }) => window.fixtureVoiceEvents[event].push(payload)),
    });
  }, event);
  const firstState = { suggestedText: "native-window-draft", agentId: "fixture-companion" };
  await Promise.all([open(main, "/chat", firstState), open(main, "/chat")]);
  const chat = await pageByLabel("work-chat");
  await until(async () => await stateOf(chat, "suggestedText") === firstState.suggestedText ||
    await chat.getByRole("textbox").evaluateAll(nodes => nodes.some(node => node.value === "native-window-draft")), "first navigation state delivered");
  assert.ok(!chat.url().includes(firstState.suggestedText));
  const chatWindow = await hwnd("对话 · 忆涟千言");
  assert.ok(chatWindow.visible && !chatWindow.child && !chatWindow.toolWindow && !chatWindow.owner);
  assert.equal((await list()).filter(win => win.module === "chat").length, 1);
  recordWindow?.("chat", new URL(chat.url()).pathname, chatWindow);
  done("two simultaneous opens create one unowned taskbar-eligible chat HWND; initial router state reaches the app without appearing in its URL");

  await open(main, "/chat?view=desktop", { attentionGoal: "fixture-goal" });
  await chat.waitForURL("**/chat?view=desktop");
  await until(async () => await stateOf(chat, "attentionGoal") === "fixture-goal", "reused window state");
  await open(main, "/chat");
  assert.equal(new URL(chat.url()).search, "?view=desktop");
  const before = chatWindow.hwnd;
  await control("chat", "minimize");
  await until(async () => (await probe("对话 · 忆涟千言"))[0]?.minimized && (await list()).find(w => w.module === "chat")?.minimized, "native minimize");
  await control("chat", "focus");
  await until(async () => {
    const win = (await probe("对话 · 忆涟千言"))[0];
    return win && !win.minimized && win.visible && win.hwnd === before;
  }, "same native HWND restored");
  done("reopening the module preserves the active destination; explicit deep link, minimize and restore use the same HWND");

  const mainToken = await invoke(main, "get_control_session_token");
  await watchVoice(main, "desktop-voice:request");
  const graphId = "native-window-graph";
  await api("POST", "/api/task-world/graphs", {
    id: graphId, nodes: [{ id: "initial", kind: "work", title: "原生窗口验收",
      input: { instruction: "验证图表加载" }, retry_policy: { max_attempts: 1 } }], edges: [],
  });
  for (const [id, title, route = "/" + id] of [
    ["workspaces", "空间"], ["knowledge", "资料库"], ["memory", "记忆"], ["settings", "设置"],
    ["logs", "日志"], ["agents", "智能体"], ["automations", "定时任务"], ["capabilities", "能力"],
    ["connectors", "画布"], ["task-world", "任务画布", "/task-world/" + graphId], ["system", "监控"],
  ]) {
    await open(main, route);
    const page = await pageByLabel("work-" + id);
    const window = await hwnd(title + " · 忆涟千言");
    assert.ok(window.visible && !window.child && !window.toolWindow && !window.owner);
    assert.ok((await invoke(page, "get_control_session_token")) === mainToken, id + " issued the current control session");
    await page.locator("main").first().waitFor();
    await page.waitForFunction(() => {
      const main = document.querySelector("main");
      return main?.querySelector("button, input, select, a[href]") &&
        !main.querySelector(".route-loading-surface") && !main.textContent.includes("刷新页面");
    });
    assert.equal(new URL(page.url()).pathname, route);
    recordWindow?.(id, route, window);
    if (id === "settings") {
      await page.getByRole("searchbox", { name: "搜索设置" }).waitFor();
      await assert.rejects(invoke(page, "desktop_voice_request", { request: { kind: "start" } }), /无权/);
      await open(page, "/software");
      await main.waitForURL("**/software");
      assert.equal(new URL(page.url()).pathname, "/settings");
    }
    await control(id, "close");
    await until(async () => (await probe(title + " · 忆涟千言")).length === 0 && !(await list()).some(w => w.module === id), id + " removed");
  }
  done("all twelve modules open separate top-level windows at their routed pages, share the active control session, and close independently; settings hands software back to main");

  for (const command of ["native_browser_tabs", "native_software_bind"]) {
    await assert.rejects(invoke(chat, command), /trusted application UI/);
  }
  await assert.rejects(invoke(chat, "desktop_capture_screen"), /main_window_required/);
  await assert.rejects(invoke(chat, "open_floating_surface", { kind: "call", expanded: false }), /trusted application UI/);
  await assert.rejects(invoke(chat, "desktop_voice_request", { request: { kind: "closed" } }), /无权/);
  await invoke(chat, "desktop_voice_request", { request: { kind: "sync" } });
  await until(() => main.evaluate(() => window.fixtureVoiceEvents["desktop-voice:request"]
    .some(event => event.source === "work-chat" && event.request.kind === "sync")), "main receives the chat voice request");
  await invoke(main, "open_floating_surface", { kind: "call", expanded: false });
  const call = await pageByLabel("call-overlay");
  await assert.rejects(invoke(call, "desktop_windows_list"));
  await invoke(main, "close_floating_surface", { kind: "call" });
  await until(async () => call.isClosed(), "call overlay closes");
  await invoke(main, "open_floating_surface", { kind: "monitor", expanded: false });
  const monitor = await pageByLabel("monitor-overlay");
  assert.ok((await invoke(monitor, "get_control_session_token")) === mainToken);
  await invoke(main, "close_floating_surface", { kind: "monitor" });
  await until(async () => monitor.isClosed(), "monitor overlay closes");
  await control("chat", "close");
  await until(async () => (await list()).length === 0 && (await probe("对话 · 忆涟千言")).length === 0, "no remaining work windows");
  await until(() => main.evaluate(() => window.fixtureVoiceEvents["desktop-voice:request"]
    .some(event => event.source === "work-chat" && event.request.kind === "closed")), "chat closure reaches main voice owner");
  assert.ok(!main.isClosed());
  done("chat relays voice requests and its close event to main, which owns the call and monitor overlays; native browser, software binding and screen capture reject work windows");
}
