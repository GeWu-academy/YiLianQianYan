import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { measureDesktop } from "./desktop-workbench-performance.mjs";
import { desktopCell } from "./desktop-edge-transfer.mjs";
import { moveValidShortcuts, settleArtwork } from "./desktop-simple-drag.mjs";
import { exerciseAppearance, exerciseMinimalIcon, exerciseWorkbenchTools, gridSize, railAction } from "./desktop-polish.mjs";
import { activePage, checkMode, enterEdit, exerciseSoftwareEntry, pageOptions, selectSimplePage, simpleManagement } from "./desktop-mode-checks.mjs";

const exe = process.argv[2];
if (!exe) throw new Error("Pass the debug yilian-native-browser-fixture.exe or an older embedded desktop build.");
const fixtureBuild = basename(exe).toLowerCase() === "yilian-native-browser-fixture.exe";
const measurement = process.argv[3];
const legacy = measurement === "--measure-baseline";
const root = await mkdtemp(join(tmpdir(), "yilian-workbench-native-"));
const report = {
  runtime: "Windows Tauri + WebView2",
  desktop: legacy ? "private Win32 desktop" : "private Win32 desktop with a shell window-tree fixture",
  executable: resolve(exe),
  checks: [],
  root,
};
const children = new Set();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const dialog = (page) => page.getByRole("dialog");
async function desktopAction(widget, name, group = "桌面管理") {
  if (name === "关闭桌面工作台") return simpleManagement(widget,name);
  await railAction(widget, "桌面操作");
  const menu = widget.getByRole("menu", {name:"桌面操作"});
  await menu.getByRole("menuitem", {name:group, exact:true}).click();
  const child=widget.getByRole("menu", {name:group, exact:true});
  await child.getByRole("button", {name, exact:true}).or(child.getByRole("menuitem", {name, exact:true})).first().click();
}

const invoke = (page, cmd, args = {}) =>
  page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
const request = (page, operation, payload) => invoke(page, "desktop_workbench_request", { operation, payload });
async function until(fn, label) {
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await sleep(200);
  }
  throw new Error("Timed out: " + label);
}
async function port(value = 0) {
  const server = createServer();
  server.listen(value, "127.0.0.1");
  await once(server, "listening");
  const result = server.address().port;
  await new Promise((done) => server.close(done));
  return result;
}
const helper = join(import.meta.dirname, "desktop-workbench-window.py");
const python = "python";
let shell;
let frontend;
let backendPort;
function launch(executable, args, options) {
  const child = spawn(executable, args, { windowsHide: true, ...options });
  children.add(child);
  return child;
}
async function startShell() {
  const child = launch(python, ["-X", "utf8", helper, "shell"], { stdio: ["ignore", "pipe", "inherit"] });
  const [line] = await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(([code]) => { throw new Error("Private desktop shell exited: " + code); }),
  ]);
  return JSON.parse(String(line));
}
async function startFrontend() {
  backendPort = await port(fixtureBuild ? 0 : 9420);
  if (!fixtureBuild) return;
  const frontendPort = await port();
  frontend = "http://127.0.0.1:" + frontendPort;
  const folder = join(import.meta.dirname, "..");
  launch(process.execPath, [
    join(folder, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(frontendPort), "--strictPort",
  ], {
    cwd: folder,
    env: { ...process.env, VITE_API_BASE: "http://127.0.0.1:" + backendPort },
    stdio: "inherit",
  });
  await until(async () => (await fetch(frontend)).ok, "isolated Vite frontend");
}
async function start() {
  const debug = await port();
  const base = "http://127.0.0.1:" + backendPort;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
  Object.assign(env, {
    YILIAN_HOST: "127.0.0.1:" + backendPort,
    YILIAN_DATA_DIR: join(root, "data"),
    YILIAN_WORKSPACE: join(root, "workspace"),
    LOCALAPPDATA: join(root, "local"),
    APPDATA: join(root, "roaming"),
    WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
  });
  if (fixtureBuild) Object.assign(env, {
    YILIAN_NATIVE_FIXTURE_ROOT: root,
    YILIAN_NATIVE_BROWSER_FRONTEND_URL: frontend,
    YILIAN_ALLOWED_ORIGINS: frontend,
  });
  const child = launch(resolve(exe), [], { cwd: root, env, stdio: "ignore" });
  const cdp = "http://127.0.0.1:" + debug;
  await until(async () => (await fetch(cdp + "/json/version")).ok, "WebView2 startup");
  const browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  const main = await until(
    async () => context.pages().find((p) =>
      p.url().startsWith(frontend || "http://tauri.localhost") && !new URL(p.url()).pathname.startsWith("/floating/"),
    ),
    "main WebView",
  );
  main.setDefaultTimeout(12000);
  await main.evaluate(() => sessionStorage.setItem("yilian.setup.deferred", "true"));
  await main.goto(new URL("/desktop", main.url()).href, { waitUntil: "domcontentloaded" });
  const token = await invoke(main, "get_control_session_token");
  async function api(method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Yilian-Control-Session": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  }
  return { main, context, child, api };
}
async function openWidget({ main, context }) {
  await invoke(main, "desktop_widget_set", { open: true });
  return waitWidget(context);
}
async function openCardTarget(host, trigger, route, scope, kind, resourceId, module) {
  const before = host.main.url();
  const confirmed = host.main.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/desktop/workbench/open" && response.request().method() === "POST",
  );
  const [response] = await Promise.all([confirmed, trigger.click()]);
  assert.deepEqual(response.request().postDataJSON(), {scope, kind, resource_id:resourceId});
  assert.ok(response.ok());
  assert.equal((await response.json()).route, route);
  const work = await until(async () => {
    for (const page of host.context.pages()) {
      if (page === host.main) continue;
      const url = new URL(page.url());
      if (url.pathname + url.search !== route) continue;
      if (await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata.currentWebview.label) === "work-" + module) return page;
    }
  }, "verified card target in the " + module + " work window");
  assert.equal(host.main.url(), before);
  return work;
}

async function waitWidget(context) {
  const widget = await until(
    async () => context.pages().find((p) => p.url().endsWith("/floating/desktop-widget")),
    "desktop WebView",
  );
  widget.setDefaultTimeout(12000);
  try {
    await checkMode(widget,false);
  } catch (error) {
    console.log("Workbench startup", await widget.evaluate(async () => ({
      visibility: document.visibilityState, content: document.body.innerText.slice(0, 200),
      monitors: await window.__TAURI_INTERNALS__.invoke("desktop_workbench_monitors").catch(String),
    })));
    throw error;
  }
  return widget;
}
async function addConversation(widget, id, group) {
  await button(widget, "添加组件").click();
  const form = dialog(widget);
  await form.getByLabel("组件类型").selectOption("conversation");
  await form.getByLabel("绑定对象").selectOption(id);
  if (group) {
    await form.getByText("大小和分组", { exact: true }).click();
    await form.getByLabel("所属分组").selectOption({ label: group });
  }
  await button(form, "添加").click();
}
async function stop(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, "exit");
    child.kill();
    await ended;
  }
  children.delete(child);
}
function done(name) {
  report.checks.push(name);
  console.log(name);
}
async function nativeState(host, points = {}, hwnd) {
  const { stdout } = await promisify(execFile)(python, [
    "-X", "utf8", helper, "state", String(host.child.pid), JSON.stringify(points), ...(hwnd ? [String(hwnd)] : []),
  ], { windowsHide: true });
  return JSON.parse(stdout);
}
async function checkDesktop(host, widget, expectedHwnd) {
  let nativeWindow;
  let nativeError;
  const state = await until(async () => {
    nativeWindow = await nativeState(host, {}, expectedHwnd).catch((error) => {
      nativeError = String(error);
      throw error;
    });
    return nativeWindow.visible && nativeWindow;
  }, "visible workbench HWND").catch(async (error) => {
    report.visibilityFailure = {
      native: nativeWindow,
      nativeError,
      monitor: await invoke(host.main, "desktop_workbench_monitors").catch(String),
    };
    throw error;
  });
  assert.ok(state.child, "view mode uses a desktop child window");
  assert.equal(state.parent, shell.worker, "the workbench is directly parented to WorkerW");
  assert.equal(state.parentClass, "WorkerW");
  assert.equal(state.iconView, shell.icons);
  assert.ok(state.iconBelow, "the workbench is above its SHELLDLL_DefView sibling");
  assert.deepEqual(state.rect, state.workArea, "desktop host fills exactly the selected monitor work area");
  if (expectedHwnd) assert.equal(state.hwnd, expectedHwnd, "the same HWND returns to the desktop");

  const sample = await widget.evaluate(() => {
    const rects = [...document.querySelectorAll("[data-desktop-region]")].map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
    const inside = ([x, y], rect) => x > rect.left - 6 && x < rect.right + 6 && y > rect.top - 6 && y < rect.bottom + 6;
    const target = (selector) => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
      return [x + width / 2, y + height / 2];
    };
    const gap = [];
    for (const x of [0.2, 0.4, 0.6, 0.8]) {
      for (const y of [0.35, 0.55, 0.75, 0.9]) {
        const point = [x * innerWidth, y * innerHeight];
        if (!rects.some((rect) => inside(point, rect))) gap.push(point);
      }
    }
    return { card: target(".dw-card[data-card]"), formerRail: [innerWidth-28,innerHeight/2], gap };
  });
  assert.ok(sample.gap.length > 1, "find multiple uncovered points in the WebView viewport");
  const points = { card: sample.card, formerRail: sample.formerRail, gapA: sample.gap[0], gapB: sample.gap.at(-1) };
  let last;
  const native = await until(async () => {
    last = await nativeState(host, points, state.hwnd).catch((error) => {
      nativeError = String(error);
      throw error;
    });
    return last.regionType > 1 && last.hits.card && !last.hits.formerRail && !last.hits.gapA && !last.hits.gapB && last;
  }, "simple mode captures cards and releases the former page rail and desktop gaps").catch(async (error) => {
    report.regionFailure = {
      points,
      native: last,
      nativeError,
      render: await widget.evaluate(() => ({
        editing: document.querySelector(".dw-workbench")?.getAttribute("data-editing"),
        fullscreen: document.querySelector(".dw-workbench")?.getAttribute("data-desktop-fullscreen"),
        viewport: [innerWidth, innerHeight, devicePixelRatio],
        elements: [...document.querySelectorAll("[data-desktop-region]")].map((node) => ({
          className: node.className,
          rect: node.getBoundingClientRect().toJSON(),
        })),
      })),
    };
    throw error;
  });
  const [left, top, right, bottom] = native.rect;
  const monitorArea = (right - left) * (bottom - top);
  const regionArea = native.regions.reduce((area, [x, y, r, b]) => area + (r - x) * (b - y), 0);
  assert.ok(regionArea > 0 && regionArea < monitorArea / 2, "Windows clips the ordinary view to small regions");
  return native;
}
async function checkExpandedRegion(host, widget, hwnd) {
  const center = await widget.evaluate(() => [innerWidth / 2, innerHeight / 2]);
  const editor = await until(async () => {
    const state = await nativeState(host, { center }, hwnd);
    return state.child && state.visible && state.hits.center && state;
  }, "expanded desktop workbench accepts input beyond the card regions");
  assert.equal(editor.hwnd, hwnd);
  assert.equal(editor.parent, shell.worker);
}
async function shortcutPages(host) {
  const shortcuts = join(root, "shortcuts");
  await mkdir(shortcuts);
  const program = join(root, "shortcut-launch.cmd");
  const result = join(root, "shortcut-opened.txt");
  await writeFile(program, '@echo off\r\n> "%~dp0shortcut-opened.txt" echo launcher-ok\r\n');
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
    "$shell=New-Object -ComObject WScript.Shell",
    "foreach($name in @('Fixture App','Fixture Game')) {",
    "$link=$shell.CreateShortcut((Join-Path $env:YILIAN_QA_SHORTCUTS ($name+'.lnk')))",
    "$link.TargetPath=$env:YILIAN_QA_SHORTCUT_PROGRAM",
    "$artwork=if($name -eq 'Fixture App'){'explorer.exe'}else{'System32\\notepad.exe'}",
    "$link.IconLocation=(Join-Path $env:SystemRoot $artwork)+',0'",
    "$link.WindowStyle=7",
    "$link.Save()",
    "}",
  ].join("\n")], { windowsHide: true, env: { ...process.env, YILIAN_QA_SHORTCUTS: shortcuts, YILIAN_QA_SHORTCUT_PROGRAM: program } });

  const token = await invoke(host.main, "get_control_session_token");
  const coverResponse = await fetch("http://127.0.0.1:" + backendPort + "/api/resources/ingest?name=fixture-cover.png", {
    method: "POST",
    headers: { "X-Yilian-Control-Session": token, "Content-Type": "image/png" },
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAMCAIAAADZF8uwAAAAFElEQVR4nGN4NXEnQcQwqmgwKgIASuk9UDnf664AAAAASUVORK5CYII=", "base64"),
  });
  assert.ok(coverResponse.ok, await coverResponse.clone().text());
  const cover = await coverResponse.json();

  await invoke(host.main, "desktop_widget_set", { open: true });
  const webview = await until(async () => host.context.pages().find(page => page.url().endsWith("/floating/desktop-widget")), "shortcut page WebView");
  const gameEntry = (await invoke(webview,"desktop_shortcuts")).find(entry=>entry.title === "Fixture Game");
  assert.ok(gameEntry);
  const iconHeader = await webview.evaluate(async (id) => {
    try {
      const data = await window.__TAURI_INTERNALS__.invoke("desktop_shortcut_icon", { id });
      return Array.from(new Uint8Array(data).slice(0, 8));
    } catch (error) { return String(error); }
  }, gameEntry.id);
  assert.deepEqual(iconHeader, [137,80,78,71,13,10,26,10], "native bridge returns raw PNG bytes");
  const widget = await waitWidget(host.context);
  const pages = widget.getByRole("navigation", { name: "桌面分页" });
  async function addPage(name, viaRail = true) {
    await enterEdit(widget);
    if (viaRail) await button(pages,"新建桌面页").click();
    else await (await pageOptions(widget)).getByRole("menuitem",{name:"新建一页",exact:true}).click();
    await dialog(widget).getByLabel("页面名称").fill(name);
    await button(dialog(widget), "添加").click();
  }
  await addPage("答辩");
  await button(pages, "答辩").waitFor();
  await checkMode(widget,true);
  const placement = await widget.locator(".dw-scroll > .dw-grid").evaluate(grid => {
    const rect = grid.getBoundingClientRect();
    const style = getComputedStyle(grid);
    const width = (rect.width + parseFloat(style.columnGap)) / Number(style.getPropertyValue("--dw-columns"));
    const height = parseFloat(style.gridAutoRows) + parseFloat(style.rowGap);
    return { x: rect.left + width * 2.1, y: rect.top + height * 2.1 };
  });
  await widget.mouse.click(placement.x, placement.y, {button: "right"});
  await widget.getByRole("menuitem", { name: "添加组件", exact: true }).click();
  await widget.getByRole("menuitem", { name: "快捷方式", exact: true }).click();
  const picker = dialog(widget);
  const previewIcons = picker.locator(".dw-option-art img");
  await until(async () => await previewIcons.evaluateAll(images =>
    images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0)),
    "both shortcuts have a decoded native image in the picker");
  report.pickerIcons = await previewIcons.evaluateAll(images => images.map(image =>
    ({ width: image.naturalWidth, height: image.naturalHeight, title: image.closest("label").title })));
  const search = picker.getByLabel("搜索桌面与开始菜单快捷方式");
  const appChoice = picker.getByRole("checkbox", { name: /Fixture App/ });
  const gameChoice = picker.getByRole("checkbox", { name: /Fixture Game/ });
  await search.fill("fixture app");
  assert.equal(await gameChoice.count(),0);
  await appChoice.check();
  await search.fill("game");
  assert.equal(await appChoice.count(),0);
  assert.equal(await gameChoice.isChecked(),false);
  await search.fill("no-match-fixture");
  await picker.getByText("没有匹配的快捷方式。",{exact:true}).waitFor();
  await search.clear();
  assert.ok(await appChoice.isChecked());
  assert.equal(await gameChoice.isChecked(),false);
  await until(async () => await previewIcons.evaluateAll(images =>
    images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0)),
    "native preview images load again after clearing the search filter");
  await picker.screenshot({path:join(root,"快捷方式选择.png"),omitBackground:true,animations:"disabled"});
  done("Searching and clearing the native icon picker preserves the selected shortcut and restores both decoded previews");
  await button(dialog(widget), "添加 1 个").click();
  await button(widget, "完成").click();
  await button(widget, "打开Fixture App").waitFor();
  const loose = widget.locator('[data-kind="application"]');
  await loose.locator("img").evaluate(img=>img.decode());
  report.looseHint=await exerciseMinimalIcon(widget, button(widget,"打开Fixture App"), "Fixture App",
    loose.locator(".dw-card-title"), join(root,"独立图标提示.png"));
  const firstSave = await request(widget, "snapshot");
  const [placedShortcut] = firstSave.layout.pages.find(page => page.name === "答辩").cards;
  assert.deepEqual([placedShortcut.x, placedShortcut.y], [2, 2]);
  assert.deepEqual([placedShortcut.w, placedShortcut.h], [1, 1]);
  assert.ok(firstSave.layout.pages[0].cards.every(card => card.id !== placedShortcut.id));
  await addPage("周末", false);
  await desktopAction(widget, "快捷方式", "添加组件");
  await dialog(widget).getByLabel("显示方式").selectOption("game");
  await dialog(widget).getByRole("checkbox", { name: /Fixture Game/ }).check();
  await button(dialog(widget), "添加 1 个").click();
  await button(widget, "完成").click();
  await button(widget, "打开Fixture Game").waitFor();
  const game = widget.locator('[data-kind="game"] img.dw-shortcut-icon');

  await until(async () => await game.evaluate(img => img.complete && img.naturalWidth > 0), "Windows shortcut icon decoded");
  await enterEdit(widget);
  await button(widget, "设置Fixture Game").click();
  await dialog(widget).getByLabel(/^游戏封面/).selectOption(cover.id);
  await button(dialog(widget), "确定").click();
  await button(widget, "完成").click();
  const artwork = widget.locator('[data-kind="game"] img.dw-game-cover');
  await until(async () => await artwork.evaluate(img => img.complete && img.naturalWidth === 12), "profile game cover displayed");
  report.gameCover=await artwork.evaluate(img=>{
    const game=img.closest("[data-card]");
    const {width,height}=game.getBoundingClientRect();
    const css=getComputedStyle(game.closest(".dw-grid"));
    return {width,height,gap:parseFloat(css.rowGap),radius:parseFloat(getComputedStyle(game).borderRadius),
      fit:getComputedStyle(img).objectFit,caption:!!game.querySelector(".dw-card-title")?.getClientRects().length};
  });
  const coverStyle=report.gameCover;
  assert.ok(Math.abs(coverStyle.height-2*coverStyle.width-coverStyle.gap)<1,"the default cover spans one column and two rows");
  assert.ok(coverStyle.radius>=16 && coverStyle.fit==="cover" && !coverStyle.caption);
  await artwork.locator("xpath=ancestor::article").screenshot({path:join(root,"游戏封面.png"),omitBackground:true});
  await button(widget, "打开Fixture Game").click();
  await until(async () => (await readFile(result, "utf8")).trim() === "launcher-ok", "shortcut launches selected fixture");
  await until(() => button(widget,"打开Fixture Game").isEnabled(), "the launcher finishes refreshing the page");
  await addPage("草稿区");
  await (await pageOptions(widget)).getByRole("menuitem",{name:"页面设置",exact:true}).click();
  await dialog(widget).getByLabel("页面名称").fill("阅读");
  await button(dialog(widget), "确定").click();
  await button(widget, "完成").click();
  await selectSimplePage(widget,"答辩");
  await button(widget, "打开Fixture App").waitFor();
  assert.equal(await button(widget, "打开Fixture Game").count(), 0);
  const snapshot = await request(widget, "snapshot");
  assert.deepEqual(snapshot.layout.pages.map(page => page.name), ["日常", "答辩", "周末", "阅读"]);
  assert.equal(snapshot.layout.pages.find(page => page.name === "答辩").cards[0].kind, "application");
  assert.equal(snapshot.layout.pages.find(page => page.name === "周末").cards[0].kind, "game");
  assert.equal(snapshot.layout.pages.find(page => page.name === "周末").cards[0].cover_id, cover.id);
  await checkDesktop(host, widget);
  done("create arbitrary pages from the rail and editor, rename a page, and save independent groups and launchers on the same desktop");

  const longLayout = structuredClone(snapshot.layout);
  for (let index = 1; index <= 34; index++) {
    longLayout.pages.push({ id: "topic-" + index, name: "专题 " + index, groups: [], cards: [] });
  }
  const expanded = await request(widget, "save", {
    scope: snapshot.scope, expected_revision: snapshot.revision, layout: longLayout,
  });
  assert.equal(expanded.layout.pages.length, 38);
  // Wait for the external revision to reach the live page list before opening a draft.
  await selectSimplePage(widget,"专题 33");
  await enterEdit(widget);
  await button(pages, "专题 34").click();
  assert.equal(await button(pages, "专题 34").getAttribute("aria-current"), "page");
  await button(pages,"新建桌面页").click();
  await dialog(widget).getByLabel("页面名称").fill("旅行");
  await button(dialog(widget), "添加").click();
  await button(pages, "旅行").waitFor();
  await button(widget,"完成").click();
  await checkMode(widget,false);
  const finalLayout = await request(widget, "snapshot");
  assert.equal(finalLayout.layout.pages.length, 39);
  assert.equal(finalLayout.layout.pages.at(-1).name, "旅行");
  done("a scrollable desktop page list keeps new page reachable beyond 32 pages");

  await selectSimplePage(widget,"日常");
  await enterEdit(widget);
  // Real native hit-testing must reach the desktop, not the fixture manager window.
  const managerProbe=join(import.meta.dirname,"desktop-shell-release.py");
  const managerState=async(...args)=>JSON.parse((await promisify(execFile)(python,
    ["-X","utf8",managerProbe,String(host.child.pid),...args],{windowsHide:true})).stdout);
  const manager=(await managerState()).windows.find(win=>win.visible && !win.child && !win.toolWindow && !win.owner);
  if(manager) {
    await managerState("minimize",String(manager.hwnd));
    await until(async()=>(await managerState()).windows.some(win=>win.hwnd===manager.hwnd && (!win.visible || win.minimized)),
      "manager no longer obscures the private desktop");
  }
  await promisify(execFile)(python,["-X","utf8",helper,"fixture-show-desktop",String(shell.worker)],{windowsHide:true});
  const probe = (script, ...args) => JSON.parse(execFileSync(python, ["-X", "utf8", script, ...args.map(String)],
    { windowsHide:true, encoding:"utf8" }));
  const board = await nativeState(host,{});
  const env = { widget, app:host.child, run:probe, helper, board, report, output:root,
    until:(label, read) => until(async () => read(),label) };
  await exerciseAppearance(env);
  await button(widget, "取消").click();
  await checkMode(widget,false);
  await enterEdit(widget);
  await exerciseWorkbenchTools(env);
  const path = join(shortcuts,"Fixture Game.lnk");
  const original = await readFile(path);
  assert.deepEqual((await invoke(widget,"desktop_shortcuts_from_drop",{paths:[path]})).map(item=>item.id),[gameEntry.id]);
  const geometry = await widget.locator(".dw-scroll > .dw-grid").evaluate(el=>{
    const rect=el.getBoundingClientRect(), css=getComputedStyle(el);
    const dx=(rect.width+parseFloat(css.columnGap))/Number(css.getPropertyValue("--dw-columns"));
    const dy=parseFloat(css.gridAutoRows)+parseFloat(css.rowGap);
    const at=(x,y)=>({x,y});
    return {edge:at(innerWidth/2,innerHeight-5),drop:at(rect.x+5.4*dx,rect.y+4.4*dy)};
  });
  const sourceGesture=active=>invoke(host.main,"plugin:event|emit_to",{target:{kind:"AnyLabel",label:"desktop-widget"},
    event:"desktop-workbench:gesture",payload:{kind:"native_drag",active}});
  const ole=(kind,point,effects=7,name="Fixture Game.lnk")=>invoke(widget,"fixture_desktop_shortcut_drag",{
    kind,name,...point,effects
  });
  async function enterEdge(name) {
    await sourceGesture(true);
    const edge=widget.locator('[data-native-drop-edge="1"]');
    await edge.waitFor();
    const box=await edge.boundingBox();
    const sample=await nativeState(host,{edge:[geometry.edge.x,geometry.edge.y]});
    console.log("Private entry target",JSON.stringify({requested:geometry.edge,box,hwnd:sample.hwnd,hits:sample.hits,chain:sample.chains.edge}));
    let last;
    await until(async()=>{
      const current=await ole("enter",geometry.edge,7,name).catch(String);
      if(current!==last) console.log("Private edge OLE response:",current);
      last=current;
      return current===1;
    },"private Shell IDataObject enters the registered edge HWND as COPY");
  }
  await enterEdge();
  assert.equal(await ole("drop",geometry.edge),0,"no page transfer on an early source-page drop");
  await sourceGesture(false);
  await widget.locator('[data-native-drop-edge]').first().waitFor({state:"hidden"});
  await enterEdge();
  await until(async()=>await button(pages,"答辩").getAttribute("aria-current")==="page","OLE drag previews adjacent page");
  assert.equal(await ole("drop",geometry.drop,2),0,"a MOVE-only drop must not delete the source");
  await sourceGesture(false);
  await until(async()=>await button(pages,"日常").getAttribute("aria-current")==="page","rejected drop restores source page");
  await enterEdge();
  await until(async()=>await button(pages,"答辩").getAttribute("aria-current")==="page","native file drag previews next page");
  await until(async()=>await ole("over",geometry.drop)===1,"destination HWND still accepts COPY");
  await sourceGesture(false);
  assert.equal(await ole("drop",geometry.drop),1,"a fresh COPY|MOVE|LINK mask must return COPY only");
  await widget.locator('[data-native-drop-edge]').first().waitFor({state:"hidden"});
  await button(widget,"完成").click();
  const imported=await until(async()=>{
    const saved=await request(widget,"snapshot");
    return saved.layout.pages.find(p=>p.name==="答辩").cards.find(card=>card.resource_id===gameEntry.id);
  },"native drag event creates one launcher");
  assert.deepEqual([imported.x,imported.y],[5,4]);
  assert.deepEqual(await readFile(path),original);
  report.externalDrop={source:"temporary Shell IDataObject and registered product IDropTarget",
    sourcePageEffect:0,moveOnlyEffect:0,freshCopyMoveLinkDropEffect:1,
    cell:[imported.x,imported.y],sourceBytesEqual:true};
  done("Shell IDataObject against the registered Win32 drop target refuses same-page and MOVE-only drops; after edge transfer it returns COPY only, saves [5,4], and preserves original link bytes");

  await enterEdit(widget);
  await desktopAction(widget,"小型格子","添加组件");
  const tile=widget.locator('[data-kind="grid"]');
  const compactBounds=await tile.boundingBox();
  await gridSize(tile, 2);
  const gridPoint={x:compactBounds.x+compactBounds.width/2,y:compactBounds.y+compactBounds.height/2};
  const appLink=join(shortcuts,"Fixture App.lnk");
  const appBytes=await readFile(appLink);
  const gridDrop=(kind,effects=7)=>invoke(widget,"fixture_desktop_shortcut_drag",{kind,name:"Fixture App.lnk",...gridPoint,effects});
  await until(async()=>await gridDrop("enter")===1,"the registered OLE target accepts COPY over a grid on the current page");
  await tile.locator('[data-grid-drop="ready"]').waitFor();
  const gridDropEffect=await gridDrop("drop");
  assert.equal(gridDropEffect,1);
  const filledSlot=tile.locator("[data-slot-id]").first();
  await filledSlot.waitFor();
  assert.deepEqual(await readFile(appLink),appBytes);
  report.directGridDrop={samePage:true,windowsEffect:gridDropEffect,sourceBytesEqual:true,
    square:[compactBounds.width,compactBounds.height]};
  done("Shell IDataObject drops a shortcut directly into a compact same-page grid as COPY");
  const icon = filledSlot.locator("img");
  await icon.evaluate(image=>image.decode());
  await settleArtwork(tile);
  const imageHandle = await icon.elementHandle();
  const originalSlot = await filledSlot.getAttribute("data-launch-slot");
  const destination = tile.locator("[data-launch-slot]:not([data-slot-id])").last();
  const destinationSlot = await destination.getAttribute("data-launch-slot");
  const from = await icon.boundingBox();
  const to = await destination.boundingBox();
  assert.equal(await widget.evaluate(({x,y,width,height})=>document.elementFromPoint(x+width/2,y+height/2)
    ?.closest("[data-launch-slot]")?.dataset.launchSlot,from),originalSlot);
  await widget.mouse.move(from.x+from.width/2,from.y+from.height/2);
  await widget.mouse.down();
  await widget.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:12});
  await destination.locator("xpath=self::*[@data-slot-hover='true']").waitFor();
  await widget.mouse.up();
  await until(async()=>await filledSlot.getAttribute("data-launch-slot")===destinationSlot,"real artwork moved to the target slot");
  const keptArtwork = await imageHandle.evaluate((image,index)=>
    image.isConnected && image.closest("[data-launch-slot]")?.dataset.launchSlot===index &&
    image.complete && image.naturalWidth>0 && image.currentSrc.startsWith("blob:"),destinationSlot);
  await imageHandle.dispose();
  assert.ok(keptArtwork,"repositioning an icon keeps the same decoded image node");
  await button(widget,"撤销").click();
  await until(async()=>await filledSlot.getAttribute("data-launch-slot")===originalSlot,"undo returns the source slot");
  report.sameDecodedImage = { originalSlot, destinationSlot, keptArtwork, undone:true };
  done("Repositioning the shortcut retains its decoded PNG and undo returns to the original slot");
  await tile.click({button:"right"});
  await widget.getByRole("dialog",{name:"组件设置"}).getByRole("button",{name:"设置内容"}).click();
  const contents=widget.getByRole("dialog",{name:"格子内容"});
  await contents.getByRole("checkbox",{name:/Fixture App/}).check();
  await button(contents,"确定").click();
  await button(widget,"完成").click();
  const member=tile.getByRole("button",{name:"打开Fixture App"});
  await member.waitFor();
  report.gridHint=await exerciseMinimalIcon(widget,member,"Fixture App",member.locator(".dw-slot-label"),join(root,"格内图标提示.png"));
  const stored=(await request(widget,"snapshot")).layout.pages.find(p=>p.name==="答辩").cards.find(card=>card.kind==="grid");
  assert.equal(stored.shortcuts.length,1);
  await writeFile(result,"pending");
  await member.click();
  await until(async()=>(await readFile(result,"utf8")).trim()==="launcher-ok","open shortcut through grid");
  report.gridShortcut={boundCount:stored.shortcuts.length,sqliteRevision:(await request(widget,"snapshot")).revision,launchMarker:"launcher-ok"};
  done("grid contents bound a real temporary .lnk, saved in SQLite and launched the selected test program");

  // Exercise the same registered IDropTarget without opening the editor.
  // Use two extra files so duplicate-shortcut prevention does not mask a drop.
  const sourceFiles = [["Additional Entry.lnk",appBytes],["Additional Page.url",Buffer.from("[InternetShortcut]\r\nURL=about:blank\r\n")]];
  for (const [name,bytes] of sourceFiles) await writeFile(join(shortcuts,name),bytes);
  const idFor = async name => (await invoke(widget,"desktop_shortcuts_from_drop",{paths:[join(shortcuts,name)]}))[0].id;
  const linkId=await idFor(sourceFiles[0][0]), siteId=await idFor(sourceFiles[1][0]);
  const beforeSimple=await request(widget,"snapshot");
  const answer=beforeSimple.layout.pages.find(p=>p.name==="答辩").id;
  const looseSlot=tile.locator("[data-launch-slot]:not([data-slot-id])").first();
  const slotRect=await looseSlot.boundingBox();
  const destinationPoint={x:slotRect.x+slotRect.width/2,y:slotRect.y+slotRect.height/2};
  await checkMode(widget,false);
  await until(async()=>await ole("enter",destinationPoint,7,sourceFiles[0][0])===1,"simple grid accepts a native shortcut");
  await tile.locator('[data-grid-drop="ready"]').waitFor();
  assert.equal(await ole("drop",destinationPoint,7,sourceFiles[0][0]),1);
  const packed=await until(async()=>{
    const current=await request(widget,"snapshot");
    const target=current.layout.pages.find(p=>p.id===answer).cards.find(c=>c.kind==="grid");
    return target.shortcuts?.includes(linkId) && current;
  },"simple grid saves the dropped .lnk");
  assert.equal(packed.revision,beforeSimple.revision+1);
  await checkMode(widget,false);
  await selectSimplePage(widget,"日常");
  const site=sourceFiles[1][0];
  await enterEdge(site);
  await until(async()=>await activePage(widget)===answer,"simple mode follows the .url over the page edge");
  const point=await desktopCell(widget,7,5);
  await until(async()=>await ole("over",point,7,site)===1,"simple destination accepts a copied URL");
  await sourceGesture(false);
  assert.equal(await ole("drop",point,7,site),1);
  const siteDrop=await until(async()=>{
    const current=await request(widget,"snapshot");
    const found=current.layout.pages.find(p=>p.id===answer).cards.find(c=>c.resource_id===siteId);
    return found && {revision:current.revision,cell:[found.x,found.y]};
  },"simple page saves the dropped .url");
  assert.equal(siteDrop.revision,packed.revision+1);
  assert.deepEqual(siteDrop.cell,[7,5]);
  await checkMode(widget,false);
  for (const [name,bytes] of sourceFiles) assert.deepEqual(await readFile(join(shortcuts,name)),bytes);
  report.simpleNativeDrop={before:beforeSimple.revision,lnkRevision:packed.revision,url:siteDrop,sourceBytesEqual:true};
  done("simple mode auto-saves a Shell .lnk in a grid and a .url on the next page, keeping both sources intact");
  await writeFile(result,"pending");
  const movements=await moveValidShortcuts({...env,snapshot:()=>request(widget,"snapshot")},imported,tile,stored.shortcuts[0],answer);
  assert.equal(await readFile(result,"utf8"),"pending","dragging a valid .lnk cannot invoke it");
  await widget.locator(`[data-card="${imported.id}"]`).click();
  await until(async()=>(await readFile(result,"utf8")).trim()==="launcher-ok","click still opens the moved shortcut");
  await until(()=>widget.locator(`[data-card="${imported.id}"] .dw-open-card`).isEnabled(), "click completes before reopening the desktop menu");
  report.validDrags={...movements,dragMarker:"pending",clickMarker:"launcher-ok"};
  done("simple mode moves live grid and standalone links without launching them; a subsequent click launches once requested");
  if (process.env.YILIAN_E2E_SHORTCUTS_ONLY === "1") await softwareRegistration(host,widget);
}

async function softwareRegistration(host,widget) {
  const desktop=join(import.meta.dirname,"desktop-shell-release.py");
  const run=(script,...args)=>JSON.parse(execFileSync(python,["-X","utf8",script,...args.map(String)],
    {windowsHide:true,encoding:"utf8"}));
  const manager=()=>run(desktop,host.child.pid).windows.find(win=>!win.child && !win.toolWindow && !win.owner);
  const owner=manager();
  if (owner.visible && !owner.minimized) {
    run(desktop,host.child.pid,"minimize",owner.hwnd);
    await until(async()=>manager().minimized || !manager().visible,"isolate the desktop before opening software");
  }
  await exerciseSoftwareEntry({widget,app:host.child,main:host.main,run,desktop,owner,report,output:root,
    until:(label,read)=>until(async()=>read(),label)});
  done("software opens in the same native manager; cancelling blank registration leaves the isolated catalog empty");
}

async function enableFromSettings(host) {
  await invoke(host.main, "show_main_from_desktop_pet", {desktop:true});
  await button(host.main, "组件外观与布局").click();
  const settings = host.main.getByRole("dialog", {name:"Windows 桌面美化"});
  const toggle = settings.getByRole("button", {name:/^(关闭|显示)桌面卡片$/});
  await toggle.waitFor();
  if (await toggle.textContent() === "关闭桌面卡片") {
    await toggle.click();
    await until(async () => !(await invoke(host.main, "desktop_workbench_monitors")).open, "settings hides the default cards");
  }
  await button(settings, "显示桌面卡片").click();
  await until(async () => (await invoke(host.main, "desktop_workbench_monitors")).open, "settings shows the desktop cards");
  await host.main.keyboard.press("Escape");
  await settings.waitFor({state:"hidden"});
}

async function exercise(host) {
  const first = await host.api("POST", "/api/conversations", { title: "实验记录甲" });
  const second = await host.api("POST", "/api/conversations", { title: "实验记录乙" });
  await enableFromSettings(host);
  let widget = await openWidget(host);
  assert.equal(host.context.pages().filter((p) => p.url().endsWith("/floating/desktop-widget")).length, 1);
  done("settings entry and repeat-open reuse one real widget");
  await widget.locator(".dw-card[data-card]").first().waitFor();
  const initialDesktop = await checkDesktop(host, widget);
  report.initialDesktop = initialDesktop;
  done("the native desktop host sits above SHELLDLL_DefView and simple mode releases the former toolbar region");
  const initial = await request(widget, "snapshot");
  await enterEdit(widget);
  const editControls = await widget.locator(".dw-finish").boundingBox();
  await until(async () => (await nativeState(host, {
    toolbar:[editControls.x+editControls.width/2,editControls.y+editControls.height/2],
  }, initialDesktop.hwnd)).hits.toolbar, "editing toolbar receives native input");
  done("layout editing receives input beyond the normal card regions without rebuilding the desktop host");
  await button(widget, "新建桌面页").click();
  await dialog(widget).getByLabel("页面名称").fill("实验台");
  await dialog(widget).getByText("更多设置", { exact: true }).click();
  await dialog(widget).getByLabel("卡片密度").selectOption("compact");
  await button(dialog(widget), "添加").click();
  await desktopAction(widget, "新建分组");
  await dialog(widget).getByLabel("分组名称").fill("本周");
  await button(dialog(widget), "确定").click();
  await addConversation(widget, first.id, "本周");
  await addConversation(widget, second.id, "本周");
  const grip = button(widget, "移动实验记录甲");
  await grip.focus();
  await grip.press("ArrowRight");
  await widget.getByText("这个位置已有卡片", { exact: true }).waitFor();
  await grip.press("ArrowDown");
  await button(widget, "完成").click();
  await widget.getByText("布局已保存", { exact: true }).waitFor();
  const saved = await request(widget, "snapshot");
  const page = saved.layout.pages.find((p) => p.name === "实验台");
  assert.equal(page.cards[0].x, 0);
  assert.equal(page.cards[0].y, 1);
  assert.equal(page.cards[1].resource_id, second.id);
  assert.equal(page.cards[0].group_id, page.groups[0].id);
  assert.equal(page.density, "compact");
  await checkDesktop(host, widget, initialDesktop.hwnd);
  done("two independent bindings, groups, compact density, collision rejection and keyboard move persist");
  await openCardTarget(host, button(widget, "打开实验记录乙"), "/chat/" + second.id, saved.scope, "conversation", second.id, "chat");
  done("native card revalidates its conversation in the current profile and opens its chat work window");
  await enterEdit(widget);
  await button(widget, "设置实验记录甲").click();
  await button(dialog(widget), "移除卡片").click();
  await invoke(host.main, "desktop_widget_set", {open:false});
  await button(dialog(widget), "继续编辑").click();
  assert.equal((await invoke(host.main, "desktop_workbench_monitors")).open, true);
  done("a close request from the main window lets a dirty editor keep its draft");
  await button(widget, "取消").click();
  await button(dialog(widget), "放弃修改").click();
  assert.equal((await request(widget, "snapshot")).revision, saved.revision);
  await button(widget, "打开实验记录甲").waitFor();
  await checkDesktop(host, widget, initialDesktop.hwnd);
  done("discarded changes preserve the original card and revision");
  await enterEdit(widget);
  await desktopAction(widget, "本地模板");
  await dialog(widget).getByLabel("模板名称").fill("实验布局");
  await button(dialog(widget), "保存当前布局为模板").click();
  await dialog(widget).getByLabel("预览页面").waitFor();
  const downloads = widget.waitForEvent("download", { timeout: 10000 });
  await button(dialog(widget), "导出").click();
  const download = await downloads;
  const file = join(root, "template.json");
  await download.saveAs(file);
  const exported = await readFile(file, "utf8");
  assert.ok(!exported.includes(first.id) && !exported.includes(second.id));
  assert.equal(JSON.parse(exported).format, "yilian.desktop.template");
  await button(dialog(widget), "关闭").last().click();
  await desktopAction(widget, "本地模板");
  await dialog(widget).getByLabel("选择桌面模板文件").setInputFiles(file);
  await dialog(widget).getByLabel("预览页面").waitFor();
  assert.equal((await request(widget, "snapshot")).revision, saved.revision);
  await dialog(widget).locator("fieldset select").nth(-2).selectOption(second.id);
  await button(dialog(widget), "应用模板").click();
  await widget.getByText("模板已应用", { exact: true }).waitFor();
  const applied = await request(widget, "snapshot");
  assert.equal(applied.layout.pages.find((p) => p.name === "实验台").cards[0].resource_id, second.id);
  done("portable export, import, preview without mutation, rebind and apply");
  await stop(host.child);
  host = await start();
  widget = await waitWidget(host.context);
  assert.equal((await invoke(host.main, "desktop_workbench_monitors")).open, true);
  assert.equal((await request(widget, "snapshot")).revision, applied.revision);
  const restartedDesktop = await checkDesktop(host, widget);
  assert.deepEqual(restartedDesktop.rect, initialDesktop.rect);
  done("enabled cards automatically reappear in the same desktop layer and monitor work area after restart");
  await enterEdit(widget);
  await desktopAction(widget, "布局历史");
  await dialog(widget)
    .getByRole("button", { name: new RegExp("^版本 " + saved.revision + " ·") })
    .click();
  await button(dialog(widget), "恢复此版本").click();
  await widget.getByText("历史布局已恢复", { exact: true }).waitFor();
  const restored = await request(widget, "snapshot");
  assert.deepEqual(restored.layout, saved.layout);
  assert.ok(restored.revision > applied.revision);
  assert.equal((await host.api("GET", "/api/conversations/" + second.id)).title, "实验记录乙");
  done(
    "restart restores the saved revision, then restoring history creates a new revision without editing conversations",
  );
  await enterEdit(widget);
  await button(widget, "新建桌面页").click();
  await dialog(widget).getByLabel("页面名称").fill("并行草稿");
  await button(dialog(widget), "添加").click();
  await request(host.main, "reset", { scope: initial.scope, expected_revision: restored.revision });
  await button(widget, "完成")
    .click()
    .catch(() => {});
  await button(widget, "舍弃草稿并载入").waitFor({ timeout: 25000 });
  assert.equal(await widget.locator('.dw-page-rail [aria-current="page"]').getAttribute("aria-label"), "并行草稿");
  await button(widget, "舍弃草稿并载入").click();
  assert.deepEqual((await request(widget, "snapshot")).layout, initial.layout);
  done("concurrent reset preserves the unsaved editor draft until explicit reload");
  await button(widget, "取消").click();
  // A bound approval stays pending until the user makes a decision in the main window.
  await host.api("PUT", "/api/security/approval-mode", { mode: "full_approval" });
  const workflow = await host.api("POST", "/api/workflow-graphs", {
    name: "工作台审批样例",
    definition: { schema_version:1, entry_node_id:"write", nodes:[
      { id:"write",kind:"tool",config:{type:"tool",tool_name:"write_file",arguments:{path:join(root,"workspace","pending.txt"),content:"local fixture"}} },
      { id:"done",kind:"output",config:{type:"output",template:"done"} },
    ], edges:[{from:"write",to:"done"}] },
  });
  const run = await host.api("POST", "/api/workflow-graphs/"+workflow.id+"/run", {});
  const pending = await until(async()=>(await host.api("GET","/api/approvals/pending")).approvals.find(a=>a.workflow_run_id===run.run_id),"workflow approval created");
  await button(widget, "打开1 项待确认任务").waitFor({timeout:25000});
  await button(widget, "打开1 项待确认任务").click();
  await dialog(widget).waitFor();
  await checkExpandedRegion(host, widget, restartedDesktop.hwnd);
  const approvalWindow = await openCardTarget(host, dialog(widget).getByRole("button",{name:/write_file/}),
    "/system?card=approvals&approval=" + pending.approval_id, (await request(widget, "snapshot")).scope,
    "approval", pending.approval_id, "system");
  await approvalWindow.getByRole("region",{name:"工作流审批"}).waitFor();
  assert.ok((await host.api("GET","/api/approvals/pending")).approvals.some(a=>a.approval_id===pending.approval_id));
  await checkDesktop(host, widget, restartedDesktop.hwnd);
  done("approval overlay expands its native region, opens its exact pending workflow, and then restores the card regions");
  await desktopAction(widget, "关闭桌面工作台");
  await until(async () => !(await invoke(host.main, "desktop_workbench_monitors")).open, "widget closes");
  done("widget closes while main window remains available");
  await stop(host.child);
  host = await start();
  assert.equal((await invoke(host.main, "desktop_workbench_monitors")).open, false);
  assert.equal(host.context.pages().filter((p) => p.url().endsWith("/floating/desktop-widget")).length, 0);
  const persisted = await request(host.main, "snapshot");
  assert.equal(persisted.scope, initial.scope);
  assert.deepEqual(persisted.layout, initial.layout);
  done("explicitly disabled cards stay closed after restart and retain their saved layout");
  if (fixtureBuild) await shortcutPages(host);
}
try {
  await mkdir(join(root, "data"));
  await mkdir(join(root, "workspace"));
  await startFrontend();
  if (!legacy) shell = await startShell();
  const host = await start();
  if (measurement)
    report.performance = await measureDesktop(host, legacy, invoke, until);
  else if (process.env.YILIAN_E2E_MULTI_WINDOW === "1" && fixtureBuild) {
    const { exerciseNativeWindows } = await import("./desktop-native-windows.mjs");
    await exerciseNativeWindows({ host, invoke, until, done, probe: async title => {
      const output = await promisify(execFile)(python, ["-X", "utf8", helper, "work-window", String(host.child.pid), title], {windowsHide:true});
      return JSON.parse(output.stdout);
    }});
  }
  else if (process.env.YILIAN_E2E_SOFTWARE_ENTRY_ONLY === "1" && fixtureBuild) {
    await invoke(host.main,"desktop_widget_set",{open:true});
    await softwareRegistration(host,await waitWidget(host.context));
  }
  else if (process.env.YILIAN_E2E_SHORTCUTS_ONLY === "1" && fixtureBuild) {
    await shortcutPages(host);
  }
  else await exercise(host);
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL";
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  for (const child of [...children].reverse()) await stop(child);
  const output = join(root, "results.json");
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(output);
}
