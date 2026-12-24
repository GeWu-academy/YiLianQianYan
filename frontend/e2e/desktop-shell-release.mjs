import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, open, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { exerciseNativeWindows } from "./desktop-native-windows.mjs";
import { exerciseWindowPlacement } from "./desktop-window-placement.mjs";

const [exe, evidence] = process.argv.slice(2);
const probe = join(import.meta.dirname, "desktop-shell-release.py");
const inspect = (pid, ...args) => JSON.parse(execFileSync("python", [
  "-X", "utf8", probe, String(pid), ...args.map(String),
], { encoding: "utf8", windowsHide: true }));
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(join(evidence, "profile-"));
const report = { executable: resolve(exe), checks: [], profile, native: {}, status: "running" };
const digest = createHash("sha256");
for await (const bytes of createReadStream(exe)) digest.update(bytes);
report.executableSha256 = digest.digest("hex");
const narrow = { width: 800, height: 600 };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(label, read) {
  const deadline = Date.now() + 35000;
  let error;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (cause) { error = cause; }
    await delay(175);
  }
  throw new Error("Timed out waiting for " + label + (error ? " (" + error.message + ")" : ""));
}
async function freePort(port = 0) {
  const server = createServer();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const actual = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return actual;
}
const checked = (message) => { report.checks.push(message); console.log(message); };
const named = (area, role, name) => area.getByRole(role, { name, exact: true });
const onSameRoute = (page, path) => {
  const url = new URL(page.url());
  return url.hostname === "tauri.localhost" && url.pathname === path;
};
const snap = (page, file) => page.screenshot({ path: join(evidence, file), animations: "disabled", timeout: 7000 });

let app, browser, main, appLog;
try {
  inspect(process.pid); // This invocation must run on the private desktop, before starting the app.
  const backendPort = await freePort(9420);
  const debugPort = await freePort();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|^YILIAN_|^VITE_|^WEBVIEW2_/i.test(key)) delete env[key];
  }
  Object.assign(env, {
    LOCALAPPDATA: join(profile, "local"), APPDATA: join(profile, "roaming"),
    YILIAN_HOST: "127.0.0.1:" + backendPort,
    YILIAN_DATA_DIR: join(profile, "data"), YILIAN_WORKSPACE: join(profile, "workspace"),
    WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debugPort,
  });
  await mkdir(env.YILIAN_WORKSPACE);
  appLog = await open(join(evidence, "runtime.log"), "w");
  app = spawn(exe, [], { cwd: profile, env, windowsHide: true, stdio: ["ignore", appLog.fd, appLog.fd] });
  const native = () => inspect(app.pid);
  const activated = (label, hwnd) => until(label, () => {
    const snapshot = native();
    return snapshot.windows.some(row =>
      row.hwnd === hwnd && row.visible && !row.minimized && row.active && row.keyboardFocus
    ) && snapshot;
  });
  const cdp = "http://127.0.0.1:" + debugPort;
  await until("release WebView2", async () => (await fetch(cdp + "/json/version")).ok);
  browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  context.setDefaultTimeout(9000);
  main = await until("normal desktop home", () => context.pages().find(p => onSameRoute(p, "/desktop")));
  await named(main, "heading", "桌面管理台").waitFor();
  const health = await until("embedded backend health", async () => {
    const response = await fetch("http://127.0.0.1:" + backendPort + "/api/health");
    return response.ok && await response.json();
  });
  assert.equal(health.database, "healthy");
  report.native.home = await until("visible main HWND", () => {
    const result = native();
    return result.windows.some(row => row.visible) && result;
  });
  const dock = named(main, "navigation", "桌面任务栏");
  const apps = named(dock, "button", "应用");
  await apps.waitFor();
  await snap(main, "01-home.png");
  checked("Clean profile opens /desktop from the unpacked release. The embedded backend and database report healthy.");

  const launcher = named(main, "dialog", "应用启动器");
  async function openApp(label) {
    await apps.click();
    await launcher.waitFor();
    const filter = launcher.getByRole("searchbox").or(launcher.getByRole("textbox")).first();
    await filter.fill(label);
    const choice = launcher.getByRole("button", { name: label, exact: true });
    await choice.click();
    await launcher.waitFor({ state: "hidden" });
  }

  await apps.click();
  await launcher.waitFor();
  await snap(main, "02-launcher.png");
  await main.keyboard.press("Escape");
  await launcher.waitFor({ state: "hidden" });
  await until("launcher returns keyboard focus", () => apps.evaluate(node => node === document.activeElement));

  const baseHandles = report.native.home.windows.map(row => row.hwnd);
  await openApp("设置");
  const settings = await until("separate settings WebView", () => context.pages().find(p => p !== main && onSameRoute(p, "/settings")));
  const query = named(settings, "searchbox", "搜索设置");
  await query.fill("夜间");
  await settings.getByRole("button", { name: /界面外观/ }).waitFor();
  const newHwnd = (excluded, title) => native().windows.find(row => row.visible && !excluded.includes(row.hwnd)
    && row.title === title + " · 忆涟千言" && !row.toolWindow && !row.owner && !row.child);
  const settingsHandle = (await until("independent visible settings HWND", () => newHwnd(baseHandles, "设置"))).hwnd;
  report.native.settingsOpened = native();
  await snap(settings, "03-settings.png");
  checked("Launcher search opens settings in its own top-level HWND and WebView. Settings search accepts input.");

  await openApp("空间");
  const spaces = await until("separate workspaces WebView", () => context.pages().find(p => p !== main && onSameRoute(p, "/workspaces")));
  await named(spaces, "button", "新建空间").click();
  const form = spaces.getByRole("dialog");
  const field = named(form, "textbox", "名称");
  const draft = "桌面窗口未保存草稿";
  await field.fill(draft);
  const spacesHandle = (await until("independent visible spaces HWND", () => newHwnd([...baseHandles, settingsHandle], "空间"))).hwnd;
  report.native.twoWindows = native();
  assert.equal(new URL(main.url()).pathname, "/desktop");
  await snap(spaces, "04-workspace-draft.png");

  inspect(app.pid, "minimize", spacesHandle);
  report.native.minimized = await until("Windows minimized the spaces HWND", () => {
    const value = native();
    return value.windows.some(row => row.hwnd === spacesHandle && row.minimized) && value;
  });
  const windowList = named(dock, "button", "更多");
  const list = named(main, "dialog", "窗口管理");
  const switchSpaces = list.getByRole("button", { name: /^空间(\s*已最小化)?$/ });
  await windowList.click();
  await switchSpaces.click();
  report.native.restored = await until("taskbar restores the same spaces HWND", () => {
    const value = native();
    return value.windows.some(row => row.hwnd === spacesHandle && row.visible && !row.minimized) && value;
  });
  assert.equal(await field.inputValue(), draft);
  checked("Two distinct native work windows coexist. Windows minimize and taskbar restore retain the original HWND and unsaved form.");

  await windowList.click();
  await named(list, "button", "设置").click();
  report.native.taskbarActivatedSettings = await activated("settings active in its Win32 GUI thread", settingsHandle);
  assert.equal(await query.inputValue(), "夜间");
  await windowList.click();
  await switchSpaces.click();
  report.native.taskbarActivatedSpaces = await activated("spaces active in its Win32 GUI thread", spacesHandle);
  assert.equal(await field.inputValue(), draft);
  await windowList.click();
  await list.waitFor();
  await snap(main, "05-window-list.png");
  await named(list, "button", "最小化空间").click();
  report.native.listMinimized = await until("window list minimizes the original spaces HWND", () => {
    const value = native();
    return value.windows.some(row => row.hwnd === spacesHandle && row.minimized) && value;
  });
  await list.getByRole("button", { name: /空间\s*已最小化/ }).click();
  await list.waitFor({ state: "hidden" });
  report.native.listRestored = await until("window list restores the original spaces HWND", () => {
    const value = native();
    return value.windows.some(row => row.hwnd === spacesHandle && row.visible && !row.minimized) && value;
  });
  assert.equal(await field.inputValue(), draft);
  await windowList.click();
  await named(list, "button", "关闭空间").click();
  report.native.closed = await until("only the closed work window disappeared", () => {
    const value = native();
    return !value.windows.some(row => row.hwnd === spacesHandle)
      && value.windows.some(row => row.hwnd === settingsHandle && row.visible) && value;
  });
  await until("closed space removed from taskbar", async () => (await switchSpaces.count()) === 0);
  assert.equal(await query.inputValue(), "夜间");
  await main.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  await named(dock, "button", "显示管理台").click();
  await named(main, "heading", "桌面管理台").waitFor();
  await apps.click();
  await launcher.waitFor();
  await main.keyboard.press("Escape");
  await launcher.waitFor({ state: "hidden" });
  checked("Window list buttons minimize, restore and close the spaces HWND. Restoring retains the draft, closing leaves settings intact and updates the taskbar.");

  await query.fill("空间");
  await settings.getByRole("region", {name:"搜索结果"}).getByRole("link", {name:/空间/}).click();
  const reopened = await until("settings opens the workspace link in a work window", () =>
    context.pages().find(p => p !== main && onSameRoute(p, "/workspaces")));
  await named(reopened, "button", "新建空间").waitFor();
  assert.ok(onSameRoute(settings, "/settings"));
  assert.equal(await query.inputValue(), "空间");
  await query.fill("同步");
  await settings.getByRole("region", {name:"搜索结果"}).getByRole("link", {name:/同步/}).click();
  await main.waitForURL("**/account?section=sync");
  assert.ok(onSameRoute(settings, "/settings"));
  assert.equal(await query.inputValue(), "同步");
  await named(dock, "button", "显示管理台").click();
  await named(main, "heading", "桌面管理台").waitFor();
  checked("Settings opens workspace in its own window and sends account sync to the main window with its query string; both handoffs retain the settings search.");
  await exerciseWindowPlacement({native, control: (...args) => inspect(app.pid, ...args), openApp, until, report, profile});
  checked("Settings and spaces reopen with independent Win32 bounds. Maximized settings retains its normal rectangle, minimized spaces reopens normally, and a simulated missing display restores settings within the work area.");

  await main.setViewportSize(narrow);
  await apps.click();
  await launcher.waitFor();
  assert.ok(await main.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const rect = await launcher.boundingBox();
  assert.ok(rect && rect.x >= -1 && rect.x + rect.width <= narrow.width + 1 && rect.y >= -1
    && rect.y + rect.height <= narrow.height + 1, "Launcher fits an 800×600 CSS viewport");
  await snap(main, "06-launcher-800x600.png");
  checked("Launcher and taskbar remain reachable at 800×600 without horizontal overflow.");

  const invoke = (page, command, args = {}) => page.evaluate(({command, args}) =>
    window.__TAURI_INTERNALS__.invoke(command, args), {command, args});
  const token = await invoke(main, "get_control_session_token");
  const api = async (method, path, body) => {
    const res = await fetch("http://127.0.0.1:" + backendPort + path, {
      method,
      headers: {"Content-Type": "application/json", "X-Yilian-Control-Session": token},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(res.ok, method + " " + path + " " + res.status);
    return res.json();
  };
  report.modules = [];
  await exerciseNativeWindows({ host: {main, context, api}, invoke, until: (read, label) => until(label, read),
    done: checked, probe: async title => native().windows.filter(row => row.title === title),
    recordWindow: (id, route, window) => report.modules.push({id, route, window}) });
  await named(dock, "button", "显示管理台").click();
  const conversation = await api("POST", "/api/conversations", {title:"桌面工作台导航验收"});
  const layout = await invoke(main, "desktop_workbench_request", {operation:"snapshot"});
  const target = "/chat/" + conversation.id;
  const verified = main.waitForResponse(response =>
    response.url().endsWith("/api/desktop/workbench/open") && response.request().method() === "POST" && response.ok());
  await invoke(main, "desktop_workbench_request", {operation:"open",
    payload:{scope:layout.scope, kind:"conversation", resource_id:conversation.id}});
  await verified;
  const linked = await until("verified workbench deep-link", () => context.pages().find(page => onSameRoute(page, target)));
  const targetHwnd = (await until("workbench target window", () => native().windows.find(row => row.title === "对话 · 忆涟千言"))).hwnd;
  assert.ok(onSameRoute(main, "/desktop"));
  await named(linked, "button", "显示管理台").click();
  await until("workbench target yields focus to main", () => native().windows.some(row => row.title === "忆涟千言" && row.active));
  // Deliver the same main-window event produced by the pet's native menu selection.
  await invoke(main, "plugin:event|emit_to", {target:{kind:"AnyLabel", label:"main"}, event:"desktop-pet:open-chat", payload:null});
  report.native.petRouted = await activated("pet menu event restores the existing chat window", targetHwnd);
  assert.ok(onSameRoute(linked, target));
  assert.ok(onSameRoute(main, "/desktop"));
  checked("Native workbench open revalidates the conversation through the backend and opens its exact work window. The pet menu's navigation event restores that same conversation HWND.");
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = String(error?.stack || error);
  if (browser) {
    report.pages = [];
    for (const page of browser.contexts()[0].pages()) {
      const entry = { path: page.url() };
      if (entry.path.includes("tauri.localhost")) {
        entry.body = await page.locator("body").innerText({timeout:1500}).catch(() => "");
        await snap(page, "failure-" + report.pages.length + ".png").catch(() => {});
      }
      report.pages.push(entry);
    }
  }
  if (app) report.native.failure = inspect(app.pid);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (app && app.exitCode === null) app.kill();
  await appLog?.close();
  await writeFile(join(evidence, "report.json"), JSON.stringify(report, null, 2));
}
