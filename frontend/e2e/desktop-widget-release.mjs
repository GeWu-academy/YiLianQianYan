import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { openWidgetProxy } from "./desktop-widget-proxy.mjs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { exercisePageCreation } from "./desktop-page-creation.mjs";
import { exerciseAppearance, exerciseWorkbenchTools, railAction } from "./desktop-polish.mjs";
import { checkNormalCanvas, exerciseBottomDock } from "./desktop-scroll-checks.mjs";
import { measureDesktopMenu } from "./desktop-menu-timing.mjs";
import { checkMode, enterEdit, exerciseDesktopPreferences, exerciseModeSwitches, exerciseSoftwareEntry, openDesktopMenu, saveToSimple, selectSimplePage, simpleManagement } from "./desktop-mode-checks.mjs";

const [exe, output] = process.argv.slice(2).map(value => resolve(value));
const noShell = process.argv.includes("--no-shell");
const helper = join(import.meta.dirname, "desktop-workbench-window.py");
const desktop = join(import.meta.dirname, "desktop-shell-release.py");
const run = (script, ...args) => JSON.parse(execFileSync("python", ["-X", "utf8", script, ...args.map(String)],
  { encoding: "utf8", windowsHide: true }));
const desktopName = run(desktop, process.pid).desktop;
const profile = await mkdtemp(join(tmpdir(), "yilian-widget-release-"));
const report = { desktopName, shell: noShell ? "private desktop without a Shell" : "registered private WorkerW/SHELLDLL_DefView fixture",
  binary: exe, status: "FAIL", steps: [] };
const digest = createHash("sha256");
for await (const buffer of createReadStream(exe)) digest.update(buffer);
report.binarySha256 = digest.digest("hex");
await mkdir(output, {recursive:true});
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function until(name, read) {
  const start = Date.now();
  let error;
  while (Date.now() - start < 20000) {
    try { const value = await read(); if (value) return value; } catch (cause) { error = cause; }
    await sleep(180);
  }
  throw new Error(name + (error ? " " + error.message : ""));
}
async function freePort(n=0) {
  const server = createServer();
  server.listen(n,"127.0.0.1");
  await once(server,"listening");
  const port = server.address().port;
  await new Promise(done=>server.close(done));
  return port;
}
let shell, app, browser, observer, frontendProxy;
const focusEvents=[];
const log = await open(join(output, "runtime.log"), "w");
const invoke = (view, cmd, args={}) => view.evaluate(({cmd,args}) => window.__TAURI_INTERNALS__.invoke(cmd,args),{cmd,args});
try {
  let handles;
  if (!noShell) {
    shell = spawn("python", ["-X","utf8",helper,"registered-shell"], {windowsHide:true,stdio:["ignore","pipe","inherit"]});
    const [line] = await Promise.race([once(shell.stdout,"data"), once(shell,"exit").then(([code])=>{throw new Error("Shell exited "+code)})]);
    handles = JSON.parse(line.toString());
    observer=spawn("python",["-X","utf8",helper,"activation-events"],{windowsHide:true,stdio:["ignore","pipe","inherit"]});
    const events=createInterface({input:observer.stdout});
    await new Promise((done,failed)=>{
      observer.once("exit",code=>failed(new Error("Focus observer exited "+code)));
      events.on("line",line=>{
        if (line==="ready") done();
        else focusEvents.push(JSON.parse(line));
      });
    });
  }
  const debug = await freePort();
  const port = await freePort();
  frontendProxy = await openWidgetProxy(port,report);
  const webviewArgs = frontendProxy.args;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/KEY|TOKEN|SECRET|PASSWORD|^YILIAN_|^WEBVIEW2_|^VITE_/i.test(k))));
  Object.assign(env,{YILIAN_HOST:"127.0.0.1:"+port, YILIAN_WORKSPACE:join(profile,"workspace"),
    YILIAN_DATA_DIR:join(profile,"data"), APPDATA:join(profile,"roaming"),LOCALAPPDATA:join(profile,"local"),
    WEBVIEW2_USER_DATA_FOLDER:join(profile,"webview"),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:webviewArgs+debug});
  await mkdir(env.YILIAN_WORKSPACE);
  const launchedAt=performance.now();
  app=spawn(exe,[],{cwd:profile,env,windowsHide:true,stdio:["ignore",log.fd,log.fd]});
  const endpoint="http://127.0.0.1:"+debug;
  await until("WebView2 startup",async()=>(await fetch(endpoint+"/json/version")).ok);
  browser=await chromium.connectOverCDP(endpoint);
  const context=browser.contexts()[0];
  context.setDefaultTimeout(10000);
  const main=await until("main window",()=>context.pages().find(p=>p.url().includes("tauri.localhost")&&!p.url().includes("/floating/")));
  const health=await until("local service",async()=>{const res=await fetch("http://127.0.0.1:"+port+"/api/health");return res.ok && await res.json();});
  assert.equal(health.database,"healthy");
  if (noShell) {
    await main.getByRole("heading",{name:"桌面管理台",exact:true}).waitFor();
    await until("visible management HWND without Shell",()=>run(desktop,app.pid).windows.some(w=>w.visible&&!w.minimized&&!w.child&&!w.toolWindow));
    report.managementVisibleWithinMs=Math.round(performance.now()-launchedAt);
    assert.ok(context.pages().every(p=>!p.url().includes("/floating/desktop-widget")));
    report.steps.push("Without a Shell on the private desktop the packaged management window opens and no component is created.");
  } else {
    const widget=await until("clean-profile component appears automatically",()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget")));
    await widget.locator(".dw-card[data-card]").first().waitFor();
    await checkMode(widget,false);
    report.initialPresentation=await widget.locator(".dw-workbench").evaluate(node=>({
      labels:node.dataset.iconLabels, tiles:node.dataset.iconTiles,
      visibleCards:[...node.querySelectorAll(".dw-card[data-card]")].map(card=>card.dataset.card),
      idleContent:node.querySelector('[data-card="pending"]')?.innerText ?? null,
    }));
    await widget.screenshot({path:join(output,"简洁首屏.png"),omitBackground:true,animations:"disabled"});
    assert.deepEqual(report.initialPresentation,{labels:"true",tiles:"false",visibleCards:["clock"],idleContent:null},
      "a fresh desktop shows single-line labels without icon tiles or idle startup cards");
    report.initialLayout=await until("default clock at the upper-right of the grid",async()=>{
      const layout=await widget.evaluate(()=>{
        const grid=document.querySelector(".dw-grid"), clock=document.querySelector("[data-card=clock]");
        if (!grid||!clock) return null;
        const box=node=>{const {x,y,right,bottom}=node.getBoundingClientRect();return {x,y,right,bottom};};
        return {columns:Number(getComputedStyle(grid).getPropertyValue("--dw-columns")),grid:box(grid),clock:box(clock),
          viewport:[innerWidth,innerHeight],scale:devicePixelRatio};
      });
      report.lastGridObservation=layout;
      return layout && Math.abs(layout.clock.right-layout.grid.right)<=3 && Math.abs(layout.clock.y-layout.grid.y)<=3 && layout;
    });
    delete report.lastGridObservation;
    report.steps.push("Fresh profile displays native components automatically on startup.");
    const points=await widget.evaluate(()=>{
      const rects=[...document.querySelectorAll("[data-desktop-region]")].map(n=>n.getBoundingClientRect());
      const card=document.querySelector(".dw-card[data-card]").getBoundingClientRect();
      for(let y=20;y<innerHeight-8;y+=32)for(let x=20;x<innerWidth-8;x+=32) {
        if(rects.every(r=>x<r.left-8||x>r.right+8||y<r.top-8||y>r.bottom+8))return {card:[card.x+card.width/2,card.y+card.height/2],gap:[x,y]};
      }
      throw new Error("No empty space");
    });
    const owner=run(desktop,app.pid).windows.find(win=>!win.child&&!win.toolWindow&&!win.owner);
    await sleep(200);
    report.startupActivationEvents=focusEvents.filter(event=>event.pid===app.pid);
    assert.deepEqual(report.startupActivationEvents,[],"A passive startup must preserve foreground and keyboard focus");
    assert.ok(owner && !owner.visible,"Startup keeps the ordinary management window hidden when the Shell is available");
    const state=await until("interactive card and empty gap",()=>{
      const snap=run(helper,"state",app.pid,JSON.stringify(points));
      return snap.visible&&snap.child&&snap.parent===handles.worker&&snap.iconView===handles.icons&&snap.iconBelow&&
        snap.hits.card&&!snap.hits.gap&&snap.recipients.card==="component"&&snap.recipients.gap==="icon-view"&&snap;
    });
    report.native={parent:state.parentClass,child:state.child,visible:state.visible,aboveIconView:state.iconBelow,
      regionType:state.regionType,hits:state.hits,recipients:state.recipients,dpi:state.dpi};
    report.steps.push("While the management window is hidden, WindowFromPoint returns a component window at the card center and the private Shell icon view in the gap. The component remains attached to WorkerW.");
    await checkNormalCanvas(widget, report);
    await widget.screenshot({path:join(output,"widgets.png"),omitBackground:true});
    report.shellTransition=run(join(import.meta.dirname,"desktop-workbench-host-transition.py"),app.pid,state.hwnd,handles.worker);
    assert.ok(report.shellTransition.keptOwnVisibility && report.shellTransition.repairedWithoutExplicitRefresh &&
      report.shellTransition.sameParent, "board survives the Shell host transition and regains its Z order without an explicit refresh");
    report.appSwitches=run(helper,"app-switches",app.pid,state.hwnd);
    assert.ok(report.appSwitches.stages.every(stage=>stage.onTop),"Private app and desktop Z order must really switch");
    assert.ok(report.appSwitches.fixtureShows && report.appSwitches.fixtureHides,"observer sees control-window visibility transitions");
    assert.ok(report.appSwitches.stages.find(stage=>stage.target==="maximized").maximized);
    assert.deepEqual(report.appSwitches.stages.find(stage=>stage.target==="fullscreen").rect,report.appSwitches.monitor);
    assert.equal(report.appSwitches.hiddenSamples,0,"workbench disappeared during app switches");
    assert.equal(report.appSwitches.parentChanges,0,"workbench reparented during app switches");
    assert.deepEqual(report.appSwitches.events,[],"workbench emitted hide/show while switching apps");
    const scale = state.dpi / 96;
    const icon = handles.iconCenter.map((coord, i) => (coord - state.rect[i]) / scale);
    const menuAt = { x: 230, y: 160 };
    report.menuTiming = { webview:[], native:[] };
    for (const hover of [false, true, false]) {
      report.menuTiming.webview.push(await measureDesktopMenu(widget, { ...menuAt, hover }));
    }
    const openMenu = await openDesktopMenu(widget,menuAt);
    const glassPanel = async pane => pane.evaluate(el => {
      const style = getComputedStyle(el);
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const {width, height} = el.getBoundingClientRect();
      return {width, height, alpha:ctx.getImageData(0,0,1,1).data[3],
        backdrop:style.backdropFilter, labels:[...el.querySelectorAll('[role="menuitem"]')].map(item=>item.getAttribute('aria-label') || item.textContent.trim())};
    });
    report.menuRoot = await glassPanel(openMenu);
    await openMenu.screenshot({path:join(output,"root-menu.png"),omitBackground:true});
    assert.deepEqual(report.menuRoot.labels, ["编辑模式","Windows 桌面","桌面管理"]);
    assert.ok(report.menuRoot.width <= 157 && report.menuRoot.height <= 150, "compact first level");
    assert.ok(report.menuRoot.alpha > 0 && report.menuRoot.alpha < 255 && report.menuRoot.backdrop.includes("blur("), "glass first level");
    await until("native desktop icon remains exposed beside open menu", async () => {
      const menuBox = await openMenu.boundingBox();
      assert.ok(icon[0]<menuBox.x || icon[0]>=menuBox.x+menuBox.width ||
        icon[1]<menuBox.y || icon[1]>=menuBox.y+menuBox.height, "fixture icon is outside the popup");
      const menuCenter = [menuBox.x+menuBox.width/2,menuBox.y+menuBox.height/2];
      const open = run(helper,"state",app.pid,JSON.stringify({icon,menu:menuCenter,card:points.card}),state.hwnd);
      report.openMenu = {icon, menu: menuCenter, hits:open.hits, recipients:open.recipients};
      return !open.hits.icon && open.recipients.icon==="icon-view" && open.hits.menu && open.hits.card &&
        open.recipients.menu==="component" && open.recipients.card==="component";
    });
    await openMenu.getByRole("menuitem",{name:"Windows 桌面",exact:true}).click();
    const system = widget.getByRole("menu",{ name:"Windows 桌面",exact:true });
    await system.waitFor();
    await system.getByRole("status").waitFor({state:"hidden"});
    report.menuChild = await glassPanel(system);
    assert.ok(report.menuChild.width<=173);
    assert.equal(await system.locator(".dw-menu-list").evaluate(el=>getComputedStyle(el).scrollbarWidth),"none");
    assert.ok(report.menuChild.alpha > 0 && report.menuChild.alpha < 255 && report.menuChild.backdrop.includes("blur("), "glass submenu");
    await until("both menu rectangles receive input while the adjacent Explorer icon remains accessible", async () => {
      const rootBox = await openMenu.boundingBox(), childBox = await system.boundingBox();
      const center = box => [box.x+box.width/2,box.y+box.height/2];
      // This point lies inside the union's bounding rectangle but above the child.
      assert.ok(childBox.x >= rootBox.x+rootBox.width && childBox.y > rootBox.y+6);
      const sample = {icon,root:center(rootBox),child:center(childBox),gap:points.gap,
        corner:[childBox.x+childBox.width/2,rootBox.y+3]};
      const hit=run(helper,"state",app.pid,JSON.stringify(sample),state.hwnd);
      report.openSubmenu = {sample,hits:hit.hits,recipients:hit.recipients};
      return !hit.hits.icon && hit.recipients.icon==="icon-view" && hit.hits.root && hit.hits.child &&
        !hit.hits.gap && !hit.hits.corner && hit.recipients.corner==="icon-view";
    });
    await widget.screenshot({path:join(output,"shell-and-icons.png"),omitBackground:true});
    await system.getByRole("menuitem",{name:"完整系统菜单",exact:true}).click();
    await openMenu.waitFor({state:"hidden"});
    const forwarded = await until("full system menu reaches the actual private DefView", () => {
      const res = run(helper,"page-layer");
      return res.contextOwner === handles.iconList && res;
    });
    const expectedPoint = [menuAt.x,menuAt.y].map((v,i) => state.rect[i] + Math.round(v * scale));
    assert.ok(expectedPoint.every((v,i) => Math.abs(forwarded.contextPoint[i]-v)<=1));
    report.shellForward = { recipientDefView: handles.icons, list: forwarded.contextOwner,
      requested:expectedPoint, observed:forwarded.contextPoint };
    report.glass = await widget.locator("[data-card=clock]").evaluate(card => {
      const style=getComputedStyle(card);
      const canvas=document.createElement("canvas"), ctx=canvas.getContext("2d");
      ctx.fillStyle=style.backgroundColor;
      ctx.fillRect(0,0,1,1);
      return { appearance:card.closest(".dw-workbench").dataset.appearance, fill:style.backgroundColor,
        alpha:ctx.getImageData(0,0,1,1).data[3],
        gradient:style.backgroundImage, shadow:style.boxShadow, edge:getComputedStyle(card,"::after").backgroundImage,
        border:style.borderTopColor, backdrop:style.backdropFilter };
    });
    assert.equal(report.glass.appearance,"glass");
    assert.ok(report.glass.shadow.includes("inset") && report.glass.gradient.includes("gradient"));
    assert.ok(report.glass.alpha>0 && report.glass.alpha<255,report.glass.fill);
    report.steps.push("Popup leaves the original ListView icon outside its HWND region and the clock interactive. Full system menu reaches the private DefView at the original physical coordinates. Default card material is translucent glass.");
    await exerciseModeSwitches({widget,app,run,helper,until,report,board:state,output});
    await exerciseDesktopPreferences(widget,report,output);
    await simpleManagement(widget,"隐藏卡片看壁纸");
    await until("peek hides the board without destroying its HWND",async () => {
      const snapshot=await invoke(main,"desktop_workbench_monitors");
      return snapshot.open && !snapshot.visible && !run(helper,"state",app.pid,"{}",state.hwnd).visible;
    });
    report.peekSwitches=run(helper,"app-switches",app.pid,state.hwnd);
    assert.equal(report.peekSwitches.hiddenSamples,report.peekSwitches.stages.reduce((sum,stage)=>sum+stage.samples,0),
      "switching apps unintentionally exposed a peek-hidden board");
    assert.deepEqual(report.peekSwitches.events,[]);
    assert.equal(report.peekSwitches.parentChanges,0);
    // The management command invokes the same set_open(true) as the tray action.
    await invoke(main,"desktop_widget_set",{open:true});
    await until("reopen makes the same board visible again",()=>run(helper,"state",app.pid,"{}",state.hwnd).visible);
    await widget.locator('[data-card="clock"]').waitFor();
    report.steps.push("Temporarily hiding the board leaves it hidden throughout the private window switches. The shared tray/management reopen command restores the same HWND.");
    const clocks = widget.locator('.dw-card[data-kind="clock"]');
    const before = await clocks.count();
    assert.equal(before,1);
    const painted = run(helper,"fixture-icon-pixels",handles.worker);
    assert.ok(painted.visible && painted.hwnd===handles.iconList && painted.parts.glyph.ink>5 && painted.parts.label.ink>5);
    report.nativeEditIconPaint = painted;
    await enterEdit(widget);
    await until("component edit mode",()=>widget.locator(".dw-workbench").getAttribute("data-editing").then(x=>x==="true"));
    const pending = widget.locator('[data-card="pending"]');
    await pending.waitFor();
    const editPending = await pending.boundingBox();
    if (report.initialLayout.columns >= 6) {
      assert.ok(editPending.x+editPending.width<=report.initialLayout.clock.x && Math.abs(editPending.y-report.initialLayout.clock.y)<=3);
    }
    report.initialPresentation.editPending=editPending;
    report.glassBars = await widget.evaluate(() => Object.fromEntries(
      [".dw-finish", ".dw-page-rail", ".dw-avoidance"].map(selector => {
        const style = getComputedStyle(document.querySelector(selector));
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return [selector, { alpha: ctx.getImageData(0, 0, 1, 1).data[3], blur: style.backdropFilter, rim: style.boxShadow.includes("inset") }];
      })
    ));
    for (const material of Object.values(report.glassBars)) {
      assert.ok(material.alpha > 0 && material.alpha < 255 && material.blur.includes("blur(") && material.rim);
    }
    const glyph=handles.iconGlyphCenter.map((coord,i)=>(coord-state.rect[i])/scale);
    const editPoints={glyph,label:icon,clock:points.card};
    const checkEditIcon = (stage) => until("native Explorer icon and label remain exposed during "+stage,()=>{
      const shot=run(helper,"state",app.pid,JSON.stringify(editPoints),state.hwnd);
      report.editVisibility??={};
      report.editVisibility[stage]={points:editPoints,hits:shot.hits,recipients:shot.recipients,iconBelow:shot.iconBelow};
      return !shot.hits.glyph && !shot.hits.label && shot.hits.clock && shot.iconBelow &&
        shot.recipients.glyph==="icon-view" && shot.recipients.label==="icon-view" && shot.recipients.clock==="component";
    });
    await checkEditIcon("editing");
    const checkPaint = stage => {
      const observed=run(helper,"fixture-icon-pixels",handles.worker);
      assert.deepEqual(observed,painted);
      report.editVisibility[stage].visible=observed.visible;
      report.editVisibility[stage].paint=observed.parts;
    };
    checkPaint("editing");
    await exerciseWorkbenchTools({ widget, app, run, helper, until, report, board:state, output });
    await exerciseBottomDock({ widget, report, output, until, app, run, helper, board:state });
    await exerciseAppearance({widget,app,run,helper,until,report,board:state,output});
    const clockCard=widget.locator("[data-card=clock]");
    await clockCard.click({button:"right"});
    const settings=widget.getByRole("dialog",{name:"组件设置"});
    await settings.waitFor();
    await checkEditIcon("settings");
    checkPaint("settings");
    await widget.keyboard.press("Escape");
    await settings.waitFor({state:"hidden"});
    await railAction(widget, "桌面操作");
    await widget.getByRole("menuitem",{name:"添加组件",exact:true}).click();
    await widget.getByRole("menuitem",{name:"快捷方式",exact:true}).click();
    const shortcutForm=widget.getByRole("dialog",{name:"添加快捷方式",exact:true});
    const cancel=shortcutForm.getByRole("button",{name:"取消",exact:true});
    await cancel.waitFor();
    const formBox=await shortcutForm.boundingBox(), cancelBox=await cancel.boundingBox();
    assert.ok(icon[0]<formBox.x || icon[0]>=formBox.x+formBox.width ||
      icon[1]<formBox.y || icon[1]>=formBox.y+formBox.height);
    await checkEditIcon("shortcutForm");
    checkPaint("shortcutForm");
    await until("shortcut form receives native input inside its visible panel",()=>{
      const test=run(helper,"state",app.pid,JSON.stringify({form:[cancelBox.x+cancelBox.width/2,cancelBox.y+cancelBox.height/2]}),state.hwnd);
      return test.hits.form && test.recipients.form==="component";
    });
    await widget.keyboard.press("Escape");
    await shortcutForm.waitFor({state:"hidden"});
    const cb=await clockCard.boundingBox();
    await widget.mouse.move(cb.x+cb.width/2,cb.y+cb.height/2);
    await widget.mouse.down();
    await widget.mouse.move(cb.x+cb.width/2-100,cb.y+cb.height/2+25,{steps:5});
    await widget.locator(".dw-move-ghost").waitFor();
    // The current card moves from its origin; only probe the uncovered real icon here.
    const dragging=run(helper,"state",app.pid,JSON.stringify({glyph,label:icon}),state.hwnd);
    report.editVisibility.dragging={hits:dragging.hits,recipients:dragging.recipients};
    assert.deepEqual(dragging.hits,{glyph:false,label:false});
    assert.deepEqual(dragging.recipients,{glyph:"icon-view",label:"icon-view"});
    checkPaint("dragging");
    await widget.keyboard.press("Escape");
    await widget.mouse.up();
    await railAction(widget, "桌面操作");
    await widget.getByRole("menuitem",{name:"添加组件",exact:true}).click();
    await widget.getByRole("menuitem",{name:"时钟",exact:true}).click();
    await until("new clock in private draft",()=>clocks.count().then(n=>n===before+1));
    const draftBase=await invoke(widget,"desktop_workbench_request",{operation:"snapshot"});
    await saveToSimple(widget);
    const saved=await invoke(widget,"desktop_workbench_request",{operation:"snapshot"});
    assert.equal(saved.revision,draftBase.revision+1,"returning to simple mode saves one dirty layout");
    assert.equal(saved.layout.pages[0].cards.filter(card=>card.kind==="clock").length,before+1);
    report.modes.menuSave = {from:draftBase.revision,to:saved.revision,clocks:before+1};
    await until("edit finished",()=>widget.locator(".dw-workbench").getAttribute("data-editing").then(x=>x==="false"));
    await pending.waitFor({state:"detached"});
    report.steps.push("The native component menu adds a clock to the current layout. Finishing the edit saves it.");
    await exercisePageCreation({widget, main, app, helper, run, until, invoke, output, report, board:state});
    await exerciseSoftwareEntry({widget,main,app,run,desktop,owner,until,report,output});
    await simpleManagement(widget,"整理桌面图标");
    await until("management window shows on request",()=>run(desktop,app.pid).windows.some(w=>w.hwnd===owner.hwnd&&w.visible&&!w.minimized));
    await main.waitForURL("**/desktop?panel=icons");
    const permission=main.getByRole("checkbox",{name:"允许本次读取 Explorer 桌面图标"});
    await permission.waitFor();
    await main.getByRole("group",{name:"Windows 图标大小"}).getByRole("button",{name:"读取大小"}).waitFor();
    assert.equal(await permission.isChecked(),false);
    await assert.rejects(()=>invoke(main,"desktop_organizer_collect"));
    await permission.click();
    await until("native read permission set",async()=>await permission.isChecked() && (await invoke(main,"desktop_organizer_status")).enabled);
    await permission.click();
    await until("native read permission revoked",async()=>!await permission.isChecked() && !(await invoke(main,"desktop_organizer_status")).enabled);
    report.steps.push("The management window opens icon organization. Enabling and revoking read permission via its checkbox is confirmed by the packaged native command.");
    await main.keyboard.press("Escape");
    await permission.waitFor({state:"hidden"});
    const taskbar = main.getByRole("navigation",{name:"桌面任务栏"});
    const taskbarMaterial = await taskbar.evaluate(node=>getComputedStyle(node,"::before").backdropFilter);
    assert.ok(taskbarMaterial.includes("blur("));
    await taskbar.getByRole("button",{name:"应用",exact:true}).click();
    const appLauncher = main.getByRole("dialog",{name:"应用启动器"});
    await appLauncher.waitFor();
    const launcherMaterial = await appLauncher.evaluate(node=>getComputedStyle(node).backdropFilter);
    assert.ok(launcherMaterial.includes("blur("));
    await main.keyboard.press("Escape");
    await appLauncher.waitFor({state:"hidden"});
    report.glassBars.taskbar = taskbarMaterial;
    report.glassBars.launcher = launcherMaterial;
    report.steps.push("The component's Organize Desktop Icons control opens the management window directly on /desktop?panel=icons.");
    const hide=main.getByRole("button",{name:"隐藏桌面组件",exact:true});
    const show=main.getByRole("button",{name:"显示桌面组件",exact:true});
    await hide.click();
    await until("component removed",()=>!context.pages().includes(widget));
    await show.click();
    const reopened=await until("component reopened",()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget")));
    await until("saved clock after reopen",()=>reopened.locator('.dw-card[data-kind="clock"]').count().then(n=>n===before+1));
    assert.equal(await reopened.locator('[data-card="pending"]').count(),0);
    report.appearance.reopened = await reopened.locator(".dw-workbench").getAttribute("data-appearance");
    assert.equal(report.appearance.reopened, report.appearance.saved);
    await reopened.locator('.dw-workbench[data-icon-labels="true"][data-icon-tiles="true"]').waitFor();
    await selectSimplePage(reopened,"资料");
    await until("secondary page active before Hide",()=>run(helper,"page-layer").visible);
    await hide.click();
    await until("reopened component removed",()=>!context.pages().includes(reopened));
    await until("Hide releases the secondary wallpaper HWND",()=>!run(helper,"page-layer").layer);
    report.steps.push("The management window's Hide/Show controls destroy and recreate the WebView. The new clock survives, and the test closes the component.");
    // Restart the exact binary with the same profile and a new WebView2 debugging port.
    const ended=once(app,"exit");app.kill();await ended;
    await until("previous backend terminated",async()=>{
      try { await fetch("http://127.0.0.1:"+port+"/api/health"); return false; } catch { return true; }
    });
    const restartPort=await freePort();
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=webviewArgs+restartPort;
    app=spawn(exe,[],{cwd:profile,env,windowsHide:true,stdio:["ignore",log.fd,log.fd]});
    const restartEndpoint="http://127.0.0.1:"+restartPort;
    await until("restarted WebView2",async()=>(await fetch(restartEndpoint+"/json/version")).ok);
    browser=await chromium.connectOverCDP(restartEndpoint);
    const restarted=browser.contexts()[0];
    const manager=await until("returning management page",()=>restarted.pages().find(p=>p.url().includes("tauri.localhost")&&!p.url().includes("/floating/")));
    await manager.getByRole("button",{name:"显示桌面组件",exact:true}).waitFor({timeout:10000});
    await until("management is visible after explicit hide",()=>run(desktop,app.pid).windows.some(w=>w.visible&&!w.child&&!w.toolWindow));
    assert.equal((await invoke(manager,"desktop_workbench_monitors")).open,false);
    assert.ok(restarted.pages().every(p=>!p.url().includes("/floating/desktop-widget")));
    report.steps.push("Restarting the same executable with the same profile preserves the user's explicit Hide choice and reveals the management window.");
    await manager.getByRole("button",{name:"显示桌面组件",exact:true}).click();
    const restored = await until("restored component",()=>restarted.pages().find(p=>p.url().includes("/floating/desktop-widget")));
    await selectSimplePage(restored,"资料");
    await restored.locator('[data-kind="grid"]').waitFor();
    report.appearance.restarted = await restored.locator(".dw-workbench").getAttribute("data-appearance");
    assert.equal(report.appearance.restarted, report.appearance.saved);
    await restored.locator('.dw-workbench[data-icon-labels="true"][data-icon-tiles="true"] .dw-slot-label').waitFor();
    report.appearance.iconPreferencesSurviveRestart = true;
    await until("secondary page active before termination",()=>run(helper,"page-layer").visible);
    const terminated = once(app, "exit"); app.kill(); await terminated;
    await until("forced exit exposes the original test icon grid",()=>{
      const state=run(helper,"page-layer");
      return !state.layer && state.iconListVisible && state.iconCount === 1;
    });
    report.steps.push("Hiding the active secondary page and terminating the process each remove its wallpaper HWND, leaving the original private Explorer fixture icon visible.");
  }
  report.status="PASS";
} catch(error) {
  report.error=String(error);
  throw error;
} finally {
  for(const child of [app,shell,observer]) if(child && child.exitCode===null && child.signalCode===null) {
    const exited=once(child,"exit"); child.kill(); await exited;
  }
  await log.close();
  frontendProxy?.close();
  const owned = await realpath(profile);
  if (dirname(owned).toLowerCase() === (await realpath(tmpdir())).toLowerCase() && basename(owned).startsWith("yilian-widget-release-")) {
    try {
      await rm(owned, { recursive:true, force:true, maxRetries:15, retryDelay:250 });
      report.temporaryProfileRemoved = true;
    } catch(error) { report.cleanupError=String(error); report.status="FAIL"; }
  }
  await writeFile(join(output,"native-widget.json"),JSON.stringify(report,null,2)+"\n");
  if(report.cleanupError) throw new Error(report.cleanupError);
}
