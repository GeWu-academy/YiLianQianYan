import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";

export async function checkDesktopPages({main, snapshot, targetBinary, targetA, targetB, app, target, attach, release, mode, shot, check, until, evidence, captureTarget, mountLifecycle=false, softwareCatalog=false}) {
 const probe=(operation,pid,...args)=>execFileSync("python",["-X","utf8",join(import.meta.dirname,"desktop-window-probe.py"),operation,String(pid),...args.map(String)],{windowsHide:true,encoding:"utf8"}).trim();
 const catalog=softwareCatalog ? await import("./software-catalog.mjs") : null;
 if (catalog) {
  await catalog.openRegistration({main,shot,check,evidence});
 } else {
  await main.getByRole("heading", {name:"桌面管理台",exact:true}).waitFor();
  assert.equal(new URL(main.url()).pathname, "/desktop");
  await main.getByRole("button", {name:"添加软件",exact:true}).click();
 }
 const dialog = main.getByRole("dialog", {name:"登记软件",exact:true});
 await dialog.getByLabel("软件名称", {exact:true}).fill("桌面测试程序");
 await dialog.getByLabel("适配类型").selectOption("generic_fixture");
 const executableField = dialog.getByLabel("程序 EXE 绝对路径");
 if (mountLifecycle) {
  await executableField.fill(targetBinary);
 } else {
  await dialog.getByRole("button",{name:"选择程序…",exact:true}).click();
  probe("picker",app.pid,targetBinary);
  await until(()=>executableField.inputValue(),v=>v.toLowerCase()===targetBinary.toLowerCase(),"owned native picker returned selected EXE");
  check("native Windows file picker returned the selected executable to the registration form");
 }
 for (const box of await dialog.getByRole("checkbox").all()) assert.equal(await box.isChecked(),false);
 await dialog.getByRole("button", {name:"保存登记",exact:true}).click();
 await dialog.waitFor({state:"hidden"});
 const icon=main.getByRole("link", {name:"桌面测试程序",exact:true});
 const registration=(await snapshot()).registrations.find(item=>item.name==="桌面测试程序");
 assert.ok(registration);
 if (catalog) {
  await catalog.checkSingleRegistration({main,shot,check,registration});
 } else {
  await icon.waitFor();
  await shot("desktop-home-icons.png");
  await icon.click();
  assert.equal(new URL(main.url()).pathname,"/desktop/apps/"+registration.id);
  check("new profile starts at desktop; registered EXE opens its application page");
 }
 const nativePlacement=hwnd=>JSON.parse(probe("placement",target.pid,hwnd));
 const nativeViewport=main.getByLabel("软件原生显示区域",{exact:true});
 async function dockedPlacement(hwnd) {
  return until(async () => {
   const state = JSON.parse(probe("docked",target.pid,hwnd,app.pid));
   const viewport = await nativeViewport.evaluate(el => {
    const pane = el.getBoundingClientRect(), clip = el.closest(".software-main").getBoundingClientRect();
    const left = Math.max(0,pane.left,clip.left), top = Math.max(0,pane.top,clip.top);
    return [left,top,Math.min(innerWidth,pane.right,clip.right)-left,Math.min(innerHeight,pane.bottom,clip.bottom)-top].map(Math.round);
   });
   const [x,y,w,h] = viewport.map(value => Math.round(value*state.dpi/96));
   state.expected = [state.origin[0]+x,state.origin[1]+y,state.origin[0]+x+w,state.origin[1]+y+h];
   return state;
  }, s => s.visible && s.above_host && s.button_hit && s.parent_pid === null && s.rect.every((v,i)=>Math.abs(v-s.expected[i])<=1), "real top-level HWND aligned above the application page, with its button reachable at its screen position");
 }
 const placements={originalA:nativePlacement(targetA),originalB:nativePlacement(targetB)};
 const mountSelected = async (session, original) => {
  // A hidden first window is normal when the test executable inherits SW_HIDE.
  // The UI leaves it alone until the user asks to show that particular HWND.
  if (session.window.minimized || !session.window.visible) {
   assert.equal(session.window.mode,"independent");
   await main.getByRole("button",{name:"找回窗口",exact:true}).click();
   const hwnd=session.window.identity.hwnd;
   placements[original]=await until(()=>nativePlacement(hwnd),p=>p.visible&&!p.minimized,"owned target shown explicitly");
   probe("select-host",app.pid);
   await main.getByRole("button",{name:"嵌回忆涟千言",exact:true}).click();
   check("an initially hidden target stays independent until explicitly recovered",{hwnd});
  } else if (softwareCatalog && session.window.mode==="independent") {
   await main.getByRole("button",{name:"嵌回忆涟千言",exact:true}).click();
  }
  return mode("embedded");
 };
 probe("select-host",app.pid);
 const attached=await attach(registration,targetA);
 const embedded=await mountSelected(attached,"originalA");
 assert.equal(embedded.id,attached.id);
 assert.equal(embedded.window.identity.pid,target.pid);
 placements.embeddedA=await dockedPlacement(targetA);
 probe("move",app.pid,-29,17);
 placements.movedA=await dockedPlacement(targetA);
 assert.deepEqual(placements.movedA.origin,[placements.embeddedA.origin[0]-29,placements.embeddedA.origin[1]+17]);
 probe("move",app.pid,29,-17);
 assert.deepEqual((await dockedPlacement(targetA)).rect,placements.embeddedA.rect);
 check("native target follows the host when its window moves without resizing the page");
 const buttonCaption=probe("button",target.pid,targetA);
 assert.equal(buttonCaption,"Applied");
 const editValue=probe("typing",target.pid,targetA);
 assert.equal(editValue,"desk125");
 assert.equal((await snapshot()).monitors.length,0);
 if (mountLifecycle) {
  check("an owned native button and edit control respond on the selected window", {hwnd:targetA,buttonCaption,editValue});
  await shot("mounted-host.png");
  if(catalog) {
   await catalog.checkFocusAndRelease({main,until,check,shot,mode,release,snapshot,evidence,placements,dockedPlacement,nativePlacement,targetA,captureTarget,targetBinary});
   return;
  }
  // Read only the fixture's own controls. Its Win32 class leaves the rest of
  // the client area unpainted, so its pixels cannot serve as reliable evidence.
  const tab=main.getByRole("navigation",{name:"桌面页"});
  const button=name=>main.getByRole("button",{name,exact:true});
  const selected=async id=>(await snapshot()).sessions.find(item=>item.id===id);
  const waitState=(id,mode,visible,minimized)=>until(()=>selected(id),
   item=>item?.window.mode===mode && item.window.visible===visible && item.window.minimized===minimized,
   `session ${id} in ${mode}, visible=${visible}, minimized=${minimized}`);
  const goHome=async()=>{
   await until(()=>button("会话详情").isEnabled(),Boolean,"presentation settled");
   await tab.getByRole("link",{name:"图标页"}).click();
   await main.getByRole("heading",{name:"桌面管理台",exact:true}).waitFor();
  };
  const returnToApp=async()=>{
   await tab.getByRole("link",{name:"桌面测试程序"}).click();
   await button("会话详情").waitFor();
  };
  await goHome();
  await mode("independent");
  assert.deepEqual(nativePlacement(targetA),placements.originalA);
  await returnToApp();
  await mode("embedded");
  await dockedPlacement(targetA);
  check("leaving the page restores the original geometry and returning remounts the same HWND");
  for (const action of ["target-minimize","target-hide"]) {
   const minimized=action==="target-minimize";
   probe(action,target.pid,targetA);
   probe("move",app.pid,-19,11);
   await waitState(attached.id,"embedded",minimized,minimized);
   await button("找回窗口").waitFor();
   await shot(action+".png");
   await goHome();
   await waitState(attached.id,"independent",minimized,minimized);
   placements[action]=nativePlacement(targetA);
   assert.deepEqual(placements[action].normal,placements.originalA.normal);
   assert.equal(placements[action].visible,minimized);
   assert.equal(placements[action].minimized,minimized);
   probe("move",app.pid,19,-11);
   await returnToApp();
   await button("找回窗口").waitFor();
   await waitState(attached.id,"independent",minimized,minimized);
   assert.deepEqual(nativePlacement(targetA),placements[action]);
   await button("找回窗口").click();
   await waitState(attached.id,"independent",true,false);
   assert.deepEqual(nativePlacement(targetA),placements.originalA);
   probe("select-host",app.pid);
   await button("嵌回忆涟千言").click();
   await mode("embedded");
   await dockedPlacement(targetA);
   check(action+" stays in the background through host movement and page return, then explicit recovery shows the original HWND");
  }
  await button("会话详情").click();
  await main.getByRole("dialog",{name:"软件会话详情"}).waitFor();
  await mode("independent");
  assert.deepEqual(nativePlacement(targetA),placements.originalA);
  await main.keyboard.press("Escape");
  const other=await attach(registration,targetB,"连接其他窗口");
  await mountSelected(other,"originalB");
  placements.embeddedB=await dockedPlacement(targetB);
  const picker=main.getByRole("combobox",{name:"已关联会话"});
  await picker.selectOption(attached.id);
  await waitState(attached.id,"embedded",true,false);
  assert.deepEqual(nativePlacement(targetB),placements.originalB);
  await dockedPlacement(targetA);
  await picker.selectOption(other.id);
  await mode("embedded");
  assert.deepEqual(nativePlacement(targetA),placements.originalA);
  await dockedPlacement(targetB);
  check("two sessions switch without moving the wrong native window, and opening details restores the external window");
  probe("minimize",app.pid);
  await until(()=>JSON.parse(probe("state",app.pid)),s=>s.minimized,"host minimized");
  await mode("independent");
  placements.restoredB=nativePlacement(targetB);
  assert.deepEqual(placements.restoredB,placements.originalB);
  await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("fixture_main_tray_item"));
  await until(()=>JSON.parse(probe("state",app.pid)),s=>s.visible&&!s.minimized,"main window restored by tray");
  check("minimizing the host restores the selected external HWND and the tray callback recovers the host");
  await release();
  if(await picker.isVisible()) await picker.selectOption(attached.id);
  await button("断开会话…").click();
  const confirm=main.getByRole("dialog",{name:"断开软件会话"});
  await confirm.waitFor();
  probe("target-hide",target.pid,targetA);
  await until(()=>nativePlacement(targetA),window=>!window.visible,"target hidden immediately before release");
  await confirm.getByRole("button",{name:"确认断开"}).click();
  await confirm.waitFor({state:"hidden"});
  const final=await until(snapshot,data=>data.sessions.length===2&&data.sessions.every(s=>s.state==="released"),"both sessions released");
  const record=final.history.find(item=>item.session_id===attached.id && item.action==="release");
  assert.equal(record.window_evidence.visible,false);
  assert.equal(final.sessions.find(item=>item.id===attached.id).window.visible,false);
  assert.deepEqual(final.monitors,[]);
  assert.equal(final.registrations.some(r=>r.allow_actions||r.allow_observe||r.allow_content||r.allow_window_ocr),false);
  assert.equal(nativePlacement(targetA).visible,false);
  assert.deepEqual(nativePlacement(targetB),placements.originalB);
  await writeFile(join(evidence,"desktop-native-placements.json"),JSON.stringify(placements,null,2));
  await shot("released.png");
  check("both targets remain alive after disconnect, the release receipt matches a last-moment tray hide and no AI permissions are enabled");
  return;
 }
 await main.getByText("控件观察关闭",{exact:true}).waitFor();
 const monitorSwitch = main.getByRole("switch", {name:"后台监管"});
 assert.equal(await monitorSwitch.getAttribute("aria-checked"), "false");
 await monitorSwitch.click();
 const watched = await until(async () => (await snapshot()).monitors.find(item => item.session_id === attached.id),
  item => item?.state === "watching" && item.content_state === "permission_required", "fixture lifecycle monitored with content permission off");
 assert.equal(watched.registration_id, registration.id);
 assert.equal((await snapshot()).sessions.find(item => item.id === watched.session_id).window.identity.hwnd, targetA);
 await main.getByText("窗口内容监管需要软件观察许可",{exact:true}).waitFor();
 assert.equal(await monitorSwitch.getAttribute("aria-checked"), "true");
 await monitorSwitch.click();
 await until(snapshot, value => value.monitors.length === 0, "background monitoring stopped");
 await main.getByText("后台监管 · 关闭",{exact:true}).waitFor();
 await writeFile(join(evidence, "desktop-monitor.json"), JSON.stringify(watched, null, 2));
 check("background monitoring follows the selected HWND; native lifecycle is watching, content requires permission, and switch-off clears the monitor");
 await shot("desktop-native-page.png");
 probe("picture",target.pid,targetA,join(evidence,"owned-native-window.png"));
 check("owned real Win32 application reacts to its button on the selected page with observation and monitoring off");
 await main.getByRole("link",{name:"图标页",exact:true}).click();
 await mode("independent");
 placements.restoredA=nativePlacement(targetA);
 assert.deepEqual(placements.restoredA,placements.originalA);
 await main.getByRole("navigation",{name:"桌面页"}).getByRole("link",{name:"桌面测试程序"}).click();
 await mode("embedded");
 await main.getByRole("button",{name:"会话详情",exact:true}).click();
 const details=main.getByRole("dialog");
 await details.waitFor();
 await mode("independent");
 assert.deepEqual(nativePlacement(targetA),placements.originalA);
 await main.keyboard.press("Escape");
 await details.waitFor({state:"hidden"});
 check("opening session details restores the native window before the dialog; Escape dismisses the dialog");
 const other=await attach(registration,targetB,"连接其他窗口");
 await mountSelected(other,"originalB");
 placements.embeddedB=await dockedPlacement(targetB);
 const picker=main.getByRole("combobox",{name:"已关联会话"});
 await picker.selectOption(attached.id);
 await until(snapshot, v=>v.sessions.find(s=>s.id===attached.id)?.window.mode==="embedded" && v.sessions.find(s=>s.id===other.id)?.window.mode==="independent","switching displays only first HWND");
 assert.deepEqual(nativePlacement(targetB),placements.originalB);
 await picker.selectOption(other.id);
 await mode("embedded");
 const tray=()=>main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("fixture_main_tray_item"));
 probe("minimize",app.pid);
 await until(async()=>JSON.parse(probe("state",app.pid)),v=>v.minimized,"minimized host");
 await mode("independent");
 placements.restoredB=nativePlacement(targetB);
 assert.deepEqual(placements.restoredB,placements.originalB);
 await writeFile(join(evidence,"desktop-native-placements.json"),JSON.stringify(placements,null,2));
 await tray();
 await until(async()=>JSON.parse(probe("state",app.pid)),v=>v.visible&&!v.minimized,"restored after minimize");
 probe("close",app.pid);
 await until(async()=>JSON.parse(probe("state",app.pid)),v=>!v.visible,"closed to tray");
 await tray();
 await until(async()=>JSON.parse(probe("state",app.pid)),v=>v.visible&&!v.minimized,"restored closed host from tray callback");
 check("second owned window switches independently; host minimize and close restore native placement and real tray action restores the main window");
 await release();
 await picker.selectOption(attached.id);
 await main.getByRole("button",{name:"断开会话…",exact:true}).click();
 await main.getByRole("dialog",{name:"断开软件会话"}).getByRole("button",{name:"确认断开"}).click();
 await until(snapshot,v=>v.sessions.find(s=>s.id===attached.id)?.state==="released","first target released");
 const after=await snapshot();
 assert.equal(after.sessions.find(item=>item.id===attached.id).state,"released");
 assert.deepEqual(after.monitors,[]);
 await main.getByRole("button",{name:"登记与许可",exact:true}).click();
 const permissions=main.getByRole("dialog",{name:"软件登记与 AI 许可"});
 await permissions.getByRole("checkbox",{name:"允许 AI 观察已连接窗口的控件名称与结构"}).check();
 await permissions.getByRole("button",{name:"保存登记",exact:true}).click();
 await permissions.waitFor({state:"hidden"});
 await main.getByText("控件观察已允许",{exact:true}).waitFor();
 const revised=(await snapshot()).registrations.find(item=>item.id===registration.id);
 assert.equal(revised.allow_observe,true);
 assert.equal(revised.allow_content,false);
 assert.equal(revised.allow_window_ocr,false);
 assert.equal(revised.allow_actions,false);
 assert.deepEqual((await snapshot()).monitors,[]);
 check("changing control observation permission updates the selected registration only; content, OCR, AI actions and background monitoring remain off");
 const observed=await attach(revised,targetA);
 await mode("embedded");
 await monitorSwitch.click();
 const observedMonitor=()=>snapshot().then(value=>value.monitors.find(item=>item.session_id===observed.id));
 const watching=await until(observedMonitor,item=>item?.content_state==="watching","authorized monitoring sampled the native controls");
 assert.deepEqual(JSON.parse(probe("toggle",target.pid,targetA)),[0,1]);
 const changed=await until(observedMonitor,item=>item?.latest_content?.kind==="window_content_changed","native checkbox change reached background monitor");
 await main.getByText("软件窗口内容或控件状态已变化。",{exact:true}).waitFor();
 await main.getByRole("button",{name:"登记与许可",exact:true}).click();
 await permissions.getByRole("checkbox",{name:"允许 AI 观察已连接窗口的控件名称与结构"}).uncheck();
 await permissions.getByRole("button",{name:"保存登记",exact:true}).click();
 await permissions.waitFor({state:"hidden"});
 await main.getByText("控件观察关闭",{exact:true}).waitFor();
 const revoked=await until(observedMonitor,item=>!item || item.content_state==="permission_required","revoking observation stopped content sampling");
 if(revoked) await monitorSwitch.click();
 await until(snapshot,value=>value.monitors.length===0,"no background monitor after switch-off");
 await release();
 assert.deepEqual(nativePlacement(targetA),placements.originalA);
 await writeFile(join(evidence,"authorized-monitor.json"),JSON.stringify({watching,changed,revoked:revoked??null,restored:nativePlacement(targetA)},null,2));
 check("granting observation exposes a real checkbox-state change; revoking it stops sampling, disabling monitoring clears the worker, and disconnect restores the target");
 await main.getByRole("link",{name:"图标页",exact:true}).click();
 const iconBytes = await icon.evaluate(async link => {
  const id = new URL(link.href).pathname.split("/").pop();
  const data = await window.__TAURI_INTERNALS__.invoke("desktop_registered_icon", {id});
  return Array.from(new Uint8Array(data).slice(0,8));
 });
 assert.deepEqual(iconBytes,[137,80,78,71,13,10,26,10]);
 const displayedIcon=icon.locator("img");
 await displayedIcon.waitFor();
 const iconSize=await displayedIcon.evaluate(async img=>{await img.decode(); return [img.naturalWidth,img.naturalHeight];});
 assert.deepEqual(iconSize,[48,48]);
 check("the registered executable supplies the PNG icon shown on the home page");
 await main.setViewportSize({width:800,height:600});
 const cdp=await main.context().newCDPSession(main);
 await cdp.send("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1.25,mobile:false});
 assert.equal(await main.evaluate(()=>devicePixelRatio),1.25);
 const workWindow = route => until(
  () => main.context().pages().find(page => page !== main && new URL(page.url()).pathname === route),
  Boolean, "independent work window at " + route,
 );
 for (const [label, route] of [["资料库", "/knowledge"], ["记忆", "/memory"], ["空间", "/workspaces"]]) {
  const link = main.getByRole("region", {name:"常用"}).getByRole("link", {name:label, exact:true});
  await link.focus();
  await main.keyboard.press("Enter");
  const page = await workWindow(route);
  const view = await page.context().newCDPSession(page);
  await view.send("Emulation.setDeviceMetricsOverride", {width:800, height:600, deviceScaleFactor:1.25, mobile:false});
  await page.getByRole("heading", {name:label, exact:true, level:1}).waitFor();
  assert.ok(await page.evaluate(() => devicePixelRatio === 1.25 && document.documentElement.scrollWidth <= innerWidth + 1));
  await page.getByRole("button", {name:"显示管理台", exact:true}).click();
  await main.getByRole("heading", {name:"桌面管理台"}).waitFor();
  await view.send("Emulation.clearDeviceMetricsOverride");
  await view.detach();
 }
 await cdp.send("Emulation.clearDeviceMetricsOverride"); await cdp.detach();
 check("800×600 CSS viewport at WebView2 device scale 125% opens knowledge, memory and spaces in independent windows from the keyboard without page overflow");
 await main.getByRole("link", {name:"和小涟聊天", exact:true}).click();
 await workWindow("/chat");
 assert.equal(new URL(main.url()).pathname, "/desktop");
 check("icon page releases native presentation; selecting the live session reopens it; explicit disconnect restores it and main workspace remains reachable");
}
