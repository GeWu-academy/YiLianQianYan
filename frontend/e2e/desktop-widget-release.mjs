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
  const scopedPreview=process.argv.includes("--chat-preview")&&process.argv.includes("--qa-api");
  const port = await freePort(scopedPreview?19645:0);
  frontendProxy = await openWidgetProxy(port,report);
  const webviewArgs = frontendProxy.args;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/KEY|TOKEN|SECRET|PASSWORD|^YILIAN_|^WEBVIEW2_|^VITE_/i.test(k))));
  Object.assign(env,{YILIAN_HOST:"127.0.0.1:"+port, YILIAN_WORKSPACE:join(profile,"workspace"),
    YILIAN_DATA_DIR:join(profile,"data"), APPDATA:join(profile,"roaming"),LOCALAPPDATA:join(profile,"local"),
    WEBVIEW2_USER_DATA_FOLDER:join(profile,"webview"),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:webviewArgs+debug});
  if(["--team-local","--deliverables","--plan-intent","--workflow-audit","--workflow-local","--lesson-audit","--annotations","--annotation-context","--multi-annotations","--annotation-batches","--scale-notes","--follow-context"].some(arg=>process.argv.includes(arg)))env.YILIAN_PREVIEW_FIXTURE_KEY="local-test-only";
  if(process.argv.includes("--collections"))env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=" --mute-audio --disable-audio-output";
  if(process.argv.includes("--chat-preview")){
    // One shared WebView2 override prevents isolated browser children from
    // applying their own private profile and proxy. Use a dedicated QA build.
    const {readFile}=await import("node:fs/promises");
    assert((await readFile(exe)).includes("com.yilianqianyan.webpreviewqa1219"));
    delete env.WEBVIEW2_USER_DATA_FOLDER;
    // This build embeds a dedicated loopback API origin. Let the child
    // WebView exercise the production network boundary without a second proxy.
    if(scopedPreview)env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port="+debug;
    env.YILIAN_PREVIEW_FIXTURE_KEY="local-test-only";
  }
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
  if(process.argv.includes("--chat-preview")&&!process.argv.includes("--pet")){
    const options={main,invoke,port,report,output,until,frontendProxy};
    if(process.argv.includes("--team-local")){
      const {exerciseCompanion}=await import("./companion-loopback.mjs");
      await exerciseCompanion(options);
    }else if(process.argv.includes("--browser-resources")){
      const {exerciseBrowserResources}=await import("./public-browser-resources.mjs");
      await exerciseBrowserResources(options);
    }else if(process.argv.includes("--public-lookup")){
      const {exercisePublicLookup}=await import("./chat-public-lookup.mjs");
      await exercisePublicLookup(options);
    }else if(process.argv.includes("--workflow-local")){
      const {exerciseLocalWorkflow}=await import("./chat-workflow-local.mjs");
      await exerciseLocalWorkflow({...options,workspace:env.YILIAN_WORKSPACE});
    }else if(process.argv.includes("--plan-intent")){
      const {exercisePlanIntent}=await import("./chat-plan-intent.mjs");
      await exercisePlanIntent(options);
    }else if(process.argv.includes("--live-tool-audit")){
      const {exerciseLiveTools}=await import("./chat-tool-audit.mjs");
      await exerciseLiveTools({...options,workspace:env.YILIAN_WORKSPACE});
    }else if(process.argv.includes("--today-edit")){
      const {exerciseTodayEdit}=await import("./today-edit-flow.mjs");
      await exerciseTodayEdit(options);
    }else if(process.argv.includes("--app-routing")){
      const {exerciseAppRouting}=await import("./chat-app-routing.mjs");
      await exerciseAppRouting(options);
    }else if(process.argv.includes("--inline-page")){
      const {exerciseInlinePage}=await import("./chat-inline-page.mjs");
      await exerciseInlinePage(options);
    }else{
      const {exerciseChatPreview}=await import("./chat-web-preview.mjs");
      await exerciseChatPreview(options);
    }
  } else if (process.argv.includes("--restart-shell")) {
    const currentBoard=()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget"));
    const board=await until("loaded desktop",currentBoard);
    const clock=board.locator('.dw-card[data-kind="clock"]');
    await clock.waitFor();
    const point=await clock.evaluate(el=>{const rect=el.getBoundingClientRect();return [rect.x+rect.width/2,rect.y+rect.height/2];});
    const state=()=>run(helper,"state",app.pid,JSON.stringify({clock:point}));
    const initial=await until("first desktop",()=>{const s=state();return s.hits.clock&&s.parent===handles.worker&&s;});
    const initialLayout=await invoke(board,"desktop_workbench_request",{operation:"snapshot"});
    report.shellRestart={initialParent:initial.parent,initialBoard:initial.hwnd,samples:[]};
    const withStage=process.argv.includes("--with-stage");
    if(withStage){
      await board.evaluate(()=>{
        localStorage.setItem("yilian.windows.stage","on");
        localStorage.setItem("yilian.windows.stage.pinned","false");
      });
      await invoke(board,"stage_surface",{action:"resume"});
      const initialStage=await until("stage started",()=>context.pages().find(p=>p.url().includes("/floating/desktop-stage")));
      await initialStage.getByRole("button",{name:"展开 Windows 台前调度"}).waitFor();
    }
    // Only the private test fixture process is replaced, never Windows Explorer.
    const exited=once(shell,"exit");
    shell.kill();await exited;
    await sleep(2700);
    shell=spawn("python",["-X","utf8",helper,process.argv.includes("--progman")?"registered-progman":"registered-shell"],{windowsHide:true,stdio:["ignore","pipe","inherit"]});
    const [line]=await Promise.race([once(shell.stdout,"data"),once(shell,"exit").then(([code])=>{throw new Error("Replacement shell exited "+code)})]);
    const second=JSON.parse(String(line));
    report.shellRestart.newParent=second.worker;
    const start=Date.now();
    const probe=async(cmd,args)=>Promise.race([
      invoke(main,cmd,args).catch(e=>String(e)),
      sleep(3000).then(()=>"timeout")
    ]);
    const restored=await until("workbench must recover after its parent process exits",()=>{
      const details=run(helper,"check-board",app.pid,initial.hwnd);
      report.shellRestart.samples.push({...details,afterMs:Date.now()-start,webview:!!currentBoard()});
      if(!details.board || details.parent!==second.worker || !details.visible || !currentBoard())return false;
      const s=state();
      return s.hits.clock && s.visible && s.child && s.iconBelow && s;
    }).catch(async error=>{
      report.shellRestart.api=await probe("desktop_workbench_monitors");
      report.shellRestart.reopen=await probe("desktop_widget_set",{open:true});
      await sleep(1300);
      report.shellRestart.manual=run(helper,"check-board",app.pid,initial.hwnd);
      throw error;
    });
    const recovered=await until("restored desktop WebView",currentBoard);
    await recovered.locator('.dw-card[data-kind="clock"]').waitFor();
    const next=await invoke(recovered,"desktop_workbench_request",{operation:"snapshot"});
    assert.deepEqual(next.layout,initialLayout.layout);
    assert.equal(next.revision,initialLayout.revision);
    report.shellRestart.newBoard=restored.hwnd;
    report.shellRestart.parentClass=restored.parentClass;
    assert.equal(restored.parentClass,process.argv.includes("--progman")?"Progman":"WorkerW");
    if(withStage){
      const stage=await until("stage restored",()=>context.pages().find(p=>p.url().includes("/floating/desktop-stage")));
      await stage.getByRole("button",{name:"展开 Windows 台前调度"}).waitFor();
      report.shellRestart.stageRestored=true;
    }
    const mounted=await probe("desktop_workbench_monitors");
    assert(mounted.open && mounted.visible);
    await invoke(main,"desktop_widget_set",{open:false});
    await sleep(3400);
    assert.equal((await probe("desktop_workbench_monitors")).open,false);
    assert(!currentBoard());
    report.shellRestart.keptClosed=true;
    await invoke(main,"desktop_widget_set",{open:true});
    const reopened=await until("manual reopen",currentBoard);
    await reopened.locator('.dw-card[data-kind="clock"]').waitFor();
    assert.deepEqual((await invoke(reopened,"desktop_workbench_request",{operation:"snapshot"})).layout,initialLayout.layout);
    report.shellRestart.reopened=true;
    report.steps.push("独立桌面外壳退出并重新启动后自动重新挂载，组件可见可点，布局版本保持不变");
  } else if (process.argv.includes("--pet")) {
    const {exercisePet}=await import("./native-pet.mjs");
    await exercisePet({main,context,app,invoke,run,helper,until,report});
  } else if(process.argv.includes("--follow-context")){
    const {exerciseFollowContext}=await import("./follow-context.mjs");
    await exerciseFollowContext({main,invoke,port,report,output,fixtureData:env.YILIAN_DATA_DIR});
  } else if(process.argv.includes("--scale-notes")){
    const {exerciseNoteScale}=await import("./note-scale.mjs");
    await exerciseNoteScale({main,invoke,port,report,output,workspace:env.YILIAN_WORKSPACE,fixtureData:env.YILIAN_DATA_DIR});
  } else if(process.argv.includes("--annotation-batches")){
    const {exerciseAnnotationBatches}=await import("./annotation-batches.mjs");
    await exerciseAnnotationBatches({main,invoke,port,report,output,workspace:env.YILIAN_WORKSPACE});
  } else if(process.argv.includes("--multi-annotations")){
    const {exerciseMultiAnnotations}=await import("./multi-annotations.mjs");
    await exerciseMultiAnnotations({main,invoke,port,report,output,workspace:env.YILIAN_WORKSPACE});
  } else if(process.argv.includes("--annotation-context")){
    const {exerciseAnnotationContext}=await import("./annotation-context.mjs");
    await exerciseAnnotationContext({main,invoke,port,report,output,until,workspace:env.YILIAN_WORKSPACE});
  } else if(process.argv.includes("--annotations")){
    const {exerciseAnnotations}=await import("./annotations.mjs");
    const saved=await exerciseAnnotations({main,invoke,port,report,output,until,workspace:env.YILIAN_WORKSPACE,fixtureData:env.YILIAN_DATA_DIR});
    // Restart only this fixture's private client. Do not reuse the previous control session.
    const stopped=once(app,"exit"); app.kill(); await stopped;
    const nextDebug=await freePort();
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=webviewArgs+nextDebug;
    app=spawn(exe,[],{cwd:profile,env,windowsHide:true,stdio:["ignore",log.fd,log.fd]});
    const target="http://127.0.0.1:"+nextDebug;
    await until("new WebView2 session",async()=>(await fetch(target+"/json/version")).ok);
    browser=await chromium.connectOverCDP(target);
    const restarted=await until("new client",()=>browser.contexts()[0].pages().find(p=>p.url().includes("tauri.localhost")&&!p.url().includes("/floating/")));
    await until("profile reopened",async()=>(await (await fetch("http://127.0.0.1:"+port+"/api/health")).json()).database==="healthy");
    await restarted.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    await invoke(restarted,"desktop_window_open",{route:"/chat/"+saved.id});
    await restarted.waitForURL("**/chat/"+saved.id);
    await restarted.reload({waitUntil:"domcontentloaded"});
    await restarted.locator(".message-annotations").getByText(saved.body,{exact:true}).first().waitFor({timeout:11000});
    report.steps.push("隔离客户端退出并在同一临时档案重启后，能从原消息读取已保存的注释。");
  } else if(process.argv.includes("--lesson-audit")){
    const {exerciseLessons}=await import("./lesson-workflow.mjs");
    await exerciseLessons({main,invoke,port,report,output,until,workspace:env.YILIAN_WORKSPACE});
  } else if(process.argv.includes("--workflow-audit")||process.argv.includes("--workflow-local")){
    const options={main,invoke,port,report,output,workspace:env.YILIAN_WORKSPACE,until};
    if(process.argv.includes("--workflow-audit")){
      const {exerciseWorkflowAudit}=await import("./workflow-audit.mjs");
      await exerciseWorkflowAudit(options);
    }else{
      const {exerciseLocalWorkflow}=await import("./chat-workflow-local.mjs");
      await exerciseLocalWorkflow(options);
    }
  } else if(process.argv.includes("--plan-intent")){
    const {exercisePlanIntent}=await import("./chat-plan-intent.mjs");
    await exercisePlanIntent({main,invoke,port,report,until,fixtureData:env.YILIAN_DATA_DIR});
  } else if(process.argv.includes("--deliverables")){
    const {exerciseDeliverables}=await import("./chat-deliverables.mjs");
    await exerciseDeliverables({main,invoke,port,report,until,output});
  } else if(process.argv.includes("--team-local")){
    const {exerciseCompanion}=await import("./companion-loopback.mjs");
    await exerciseCompanion({main,invoke,port,report,until});
  } else if (process.argv.includes("--icon-layer")) {
    const {exerciseIconLayer}=await import("./native-icon-layer.mjs");
    await exerciseIconLayer({main,context,app,invoke,handles,run,helper,until,report});
  } else if (process.argv.includes("--agenda")) {
    const {exerciseAgenda} = await import("./desktop-agenda.mjs");
    const token=await invoke(main,"get_control_session_token");
    const api=async (method,path,body)=>{
      const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,
        headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
        body:body===undefined?undefined:JSON.stringify(body)});
      if(!response.ok)throw new Error(path+" "+response.status+" "+await response.text());
      return response.json();
    };
    await exerciseAgenda({main,context,api,invoke,run,helper,pid:app.pid,report,output,until});
  } else if (noShell) {
    await main.getByRole("heading",{name:"桌面管理台",exact:true}).waitFor();
    await until("visible management HWND without Shell",()=>run(desktop,app.pid).windows.some(w=>w.visible&&!w.minimized&&!w.child&&!w.toolWindow));
    report.managementVisibleWithinMs=Math.round(performance.now()-launchedAt);
    await main.getByRole("button",{name:"本机通知",exact:true}).click();
    const notifications=main.getByRole("dialog",{name:"本机通知"});
    await notifications.getByRole("button",{name:"通知设置"}).click();
    const preferences=main.getByRole("dialog",{name:"通知设置"});
    await preferences.getByRole("switch",{name:"小涟跟进"}).check();
    await preferences.getByRole("switch",{name:"小涟跟进"}).uncheck();
    assert.equal(await preferences.getByRole("switch").count(),4);
    if(process.env.YILIAN_TEST_LOCAL_TOAST==="1"){
      await preferences.getByRole("button",{name:"发送测试通知"}).click();
      await preferences.getByRole("status").waitFor();
      const toastResult=await until("notification result",async()=>{
        const value=await preferences.getByRole("status").innerText();
        return !value.includes("只发到这台") && value;
      });
      assert.match(toastResult,/已提交给 Windows/);
      report.localToastAccepted=true;
    }
    await preferences.screenshot({path:join(output,"本机通知.png"),animations:"disabled"});
    await main.keyboard.press("Escape");
    await notifications.waitFor({state:"hidden"});
    report.notificationSwitches=true;
    const stageTarget=spawn("python",["-X","utf8",helper,"stage-target"],{windowsHide:true});
    try{
      await until("isolated registration target",async()=>(await invoke(main,"software_programs",{source:"running"})).some(t=>t.title==="Stage QA" && t.identity.pid===stageTarget.pid));
      await main.getByRole("button",{name:"添加软件",exact:true}).click();
      const editor=main.getByRole("dialog",{name:"登记软件",exact:true});
      await editor.getByRole("searchbox").fill("Stage QA");
      const selected=editor.getByRole("button",{name:/Stage QA/});
      await selected.waitFor();
      await editor.screenshot({path:join(output,"运行窗口选择.png"),animations:"disabled"});
      await selected.click();
      const registration=editor.getByRole("button",{name:"登记并连接"});
      assert.equal(await editor.locator('input[type="checkbox"]:checked').count(),0);
      await registration.click();
      await main.locator(".desktop-app-connected").waitFor();
      await main.locator(".desktop-app-connected").click();
      const moveButton=main.getByRole("button",{name:"移到其他桌面",exact:true});
      await moveButton.waitFor();
      const box=await moveButton.boundingBox();
      assert.ok(box && box.height<=56,"desktop action fits one row");
      await main.screenshot({path:join(output,"已连接软件.png"),animations:"disabled"});
      report.registeredRunningWindow=true;
      const independent=main.getByRole("button",{name:"独立显示",exact:true});
      if(await independent.isVisible())await independent.click();
      const managed=main.getByRole("region",{name:"软件工作台"});
      await managed.getByRole("button",{name:"任务验收",exact:true}).click();
      assert.ok(await managed.getByRole("button",{name:"只读检查"}).isDisabled());
      await managed.getByRole("button",{name:"托管规则"}).click();
      const rules=main.getByRole("dialog",{name:/托管规则/});
      await rules.getByRole("checkbox",{name:/禁止 AI/}).check();
      await rules.getByRole("button",{name:"保存规则"}).click();
      await rules.waitFor({state:"hidden"});
      await managed.getByRole("button",{name:"托管规则"}).click();
      await rules.getByRole("checkbox",{name:/禁止 AI/}).waitFor();
      assert.equal(await rules.getByRole("checkbox",{name:/禁止 AI/}).isChecked(),true);
      await rules.getByRole("button",{name:"取消"}).click();
      await managed.getByRole("button",{name:"任务验收",exact:true}).click();
      await main.screenshot({path:join(output,"原生任务验收.png"),animations:"disabled"});
      report.managedRules=true;
      if(process.env.YILIAN_CHECK_MANAGED_READ==="1"){
        await main.locator(".mr-extra summary").click();
        await main.getByRole("button",{name:"登记与许可",exact:true}).click();
        const edit=main.getByRole("dialog",{name:"软件登记与 AI 许可",exact:true});
        await edit.getByRole("checkbox",{name:/允许 AI 观察已连接窗口/}).check();
        await edit.getByRole("button",{name:"保存登记",exact:true}).click();
        await edit.waitFor({state:"hidden"});
        await managed.getByRole("button",{name:"任务验收",exact:true}).click();
        await managed.getByRole("button",{name:"只读检查",exact:true}).click();
        await managed.getByText(/读取到 .* 个控件|软件没有提供可读控件/).first().waitFor();
        await main.screenshot({path:join(output,"原生只读.png"),animations:"disabled"});
        report.controlResult=await managed.getByText(/读取到 .* 个控件|软件没有提供可读控件/).first().innerText();
      }
      await main.getByRole("button",{name:"桌面位置",exact:true}).click();
      const placement=main.getByRole("dialog",{name:"桌面位置",exact:true});
      await placement.getByText("移动到 Windows 桌面",{exact:true}).waitFor();
      await placement.getByRole("button",{name:"重新读取"}).click();
      await placement.getByText("移动到 Windows 桌面",{exact:true}).waitFor();
      assert.ok(await placement.getByRole("button",{name:"重新选择窗口"}).isEnabled());
      assert.equal(await placement.locator("details").first().getAttribute("open"),null);
      await placement.screenshot({path:join(output,"桌面位置.png"),animations:"disabled"});
      await main.keyboard.press("Escape");
      await placement.waitFor({state:"hidden"});
      report.placementDialog=true;
    }catch(error){
      await main.screenshot({path:join(output,"registration-failure.png")});
      throw error;
    }finally{stageTarget.kill();}
    if(process.env.YILIAN_QA_INBOX==="1"){
      const alerts=["wechat_messages_received","notification_received","unread_increased","unread_increased"].map((kind,i)=>({
        id:"check"+i,namespace:"software",type:"software.monitor.alert",timestamp:Date.now(),source:"fixture",schema_version:1,
        payload:{registration_id:"fixture",software_name:"测试软件",alert:{id:"notice"+Math.min(i,2),kind,summary:"测试变化",observed_at:Date.now()}}
      }));
      await main.route("**/api/events*",route=>route.fulfill({headers:{"access-control-allow-origin":"*","content-type":"text/event-stream"},
        body:alerts.map(a=>"data: "+JSON.stringify(a)+"\n\n").join("")}));
      await main.reload({waitUntil:"domcontentloaded"});
      await main.locator(".inbox-badge").filter({hasText:"3"}).waitFor();
      await main.getByRole("button",{name:"本机通知"}).click();
      await main.getByText("未读增加",{exact:true}).waitFor();
      assert.equal(await main.locator(".inbox-list button").count(),3);
      await main.screenshot({path:join(output,"消息中心-模拟事件.png"),animations:"disabled"});
      await main.getByRole("button",{name:"全部已读"}).click();
      await main.locator(".inbox-badge").waitFor({state:"hidden"});
      await main.getByRole("button",{name:"通知设置"}).click();
      await main.getByRole("button",{name:"清空提醒"}).click();
      await main.getByRole("button",{name:"确认清空"}).click();
      await main.locator(".inbox-list").waitFor({state:"hidden"});
      report.inboxFixture=true;
    }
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
    assert.deepEqual(report.initialPresentation,{labels:"true",tiles:"true",visibleCards:["clock"],idleContent:null},
      "a fresh desktop uses separate glass icon tiles and single-line labels");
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
    const stageTarget=spawn("python",["-X","utf8",helper,"stage-target"],{windowsHide:true});
    try {
      await until("stage test window",async()=>(await invoke(widget,"desktop_stage")).some(t=>t.title==="Stage QA"));
      const stageMenu=await openDesktopMenu(widget,menuAt);
      await stageMenu.getByRole("menuitem",{name:"台前调度",exact:true}).click();
      const rail=await until("desktop stage overlay",()=>context.pages().find(p=>p.url().includes("/floating/desktop-stage")));
      rail.setDefaultTimeout(9000);
      const live=rail.getByRole("complementary",{name:"Windows 台前调度"});
      assert.equal(await live.getByRole("button",{name:"固定台前调度"}).getAttribute("aria-pressed"),"true");
      const running=await invoke(main,"software_programs",{source:"running"});
      assert.ok(running.some(p=>p.title==="Stage QA" && p.identity && p.executable));
      report.runningPicker=true;
      await live.getByRole("button",{name:"最小化 Stage QA",exact:true}).waitFor();
      const preview=live.locator("[data-window-preview]").first();
      await preview.waitFor();
      await sleep(350);
      const dwm=await preview.getAttribute("data-dwm");
      await live.screenshot({path:join(output,"Windows台前调度.png"),animations:"disabled"});
      await live.getByRole("button",{name:"最小化 Stage QA",exact:true}).click();
      await until("stage minimize",()=>run(helper,"stage-state").minimized);
      await rail.mouse.move(2,2);
      await live.locator(".mac-minimized[title=已最小化]").first().waitFor();
      assert.equal(await live.locator(".mac-caption").filter({hasText:"已最小化"}).count(),0);
      await live.screenshot({path:join(output,"最小化窗口.png"),animations:"disabled"});
      await live.getByRole("button",{name:"切换到 Stage QA",exact:true}).click();
      const restored=await until("stage restore",()=>{const state=run(helper,"stage-state");return state.visible && !state.minimized && state;});
      if(!restored.foreground){
        assert.ok(report.appSwitches.stages.every(s=>!s.foregroundAccepted), "private foreground available but switch failed");
        await live.getByRole("alert").filter({hasText:"系统未确认窗口切换"}).waitFor({timeout:3500});
      }
      await live.getByRole("button",{name:"收起到桌面边缘"}).click();
      await rail.getByRole("button",{name:"展开 Windows 台前调度"}).click();
      await live.getByRole("button",{name:"固定台前调度"}).click();
      await live.getByRole("button",{name:"关闭桌面入口"}).click();
      await until("stage overlay released",()=>rail.isClosed());
      report.windowsStage={dwm,listed:true,minimized:true,restored:true,focused:restored.foreground,aboveShell:restored.aboveShell,closed:true};
    } finally {stageTarget.kill();}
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
    assert.deepEqual(report.menuRoot.labels, ["编辑模式","台前调度","Windows 桌面","桌面管理"]);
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
    assert.equal(await taskbar.getAttribute("data-placement"),"top");
    const moreTools=taskbar.getByRole("button",{name:"更多",exact:true});
    const openStage=async()=>{
      await moreTools.click();
      await taskbar.getByRole("button",{name:"台前调度",exact:true}).click();
    };
    const initialArea=await main.locator(".desktop-page-area").boundingBox();
    await openStage();
    const stage=main.getByRole("complementary",{name:"台前调度窗口"});
    await stage.waitFor();
    assert.deepEqual(await main.locator(".desktop-page-area").boundingBox(),initialArea);
    await main.screenshot({path:join(output,"台前调度.png"),animations:"disabled"});
    await stage.getByRole("button",{name:"收起台前调度"}).click();
    await stage.waitFor({state:"hidden"});
    await moreTools.click();
    await taskbar.getByRole("button",{name:"状态栏移到底部"}).click();
    assert.equal(await taskbar.getAttribute("data-placement"),"bottom");
    await moreTools.click();
    await taskbar.getByRole("button",{name:"状态栏置顶"}).click();
    assert.equal(await taskbar.getAttribute("data-placement"),"top");
    report.stage={toggle:true,top:true,bottom:true};
    const taskbarMaterial = await taskbar.evaluate(node=>getComputedStyle(node).backgroundColor);
    assert.notEqual(taskbarMaterial,"rgba(0, 0, 0, 0)");
    assert.ok((await taskbar.boundingBox()).height<=44);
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
    const workCount=(await invoke(main,"desktop_windows_list")).length;
    await taskbar.getByRole("button",{name:"应用",exact:true}).click();
    await appLauncher.getByRole("button",{name:"对话",exact:true}).click();
    await until("chat stays in the main shell",()=>new URL(main.url()).pathname.startsWith("/chat"));
    assert.equal((await invoke(main,"desktop_windows_list")).length,workCount);
    await main.getByRole("complementary",{name:"会话列表",exact:true}).waitFor();
    report.chatPanel=await main.evaluate(()=>({width:innerWidth,height:innerHeight,history:document.querySelector(".conversation-sidebar").getBoundingClientRect().width}));
    if(process.env.YILIAN_QA_DICTATION_FILE){
      assert.equal(await main.getByRole("button",{name:"开始语音输入",exact:true}).count(),1);
      assert.equal(await main.getByRole("button",{name:"离线中文听写"}).count(),0);
      await main.getByRole("button",{name:"添加与更多"}).click();
      await main.getByRole("button",{name:"转写音频文件"}).waitFor();
      await main.screenshot({path:join(output,"输入框更多操作.png"),animations:"disabled"});
      await main.keyboard.press("Escape");
      await main.locator("input[aria-label=本地音频文件]").setInputFiles(process.env.YILIAN_QA_DICTATION_FILE);
      await main.waitForFunction(()=>document.querySelector('[aria-label="聊天输入"]')?.value.includes("开会"),null,{timeout:95000});
      const composer=main.getByLabel("聊天输入",{exact:true});
      const result=await composer.inputValue();
      await main.screenshot({path:join(output,"安装包语音输入.png"),animations:"disabled"});
      await composer.fill("");
      report.offlineSTT=result;
    }
    const pageBefore=await main.locator(".desktop-page-area").boundingBox();
    await openStage();await stage.waitFor();
    await stage.getByRole("button",{name:"带到台前 对话"}).waitFor();
    assert.deepEqual(await main.locator(".desktop-page-area").boundingBox(),pageBefore);
    await main.screenshot({path:join(output,"台前调度.png"),animations:"disabled"});
    await main.keyboard.press("Escape");
    await stage.waitFor({state:"hidden"});
    assert.ok(new URL(main.url()).pathname.startsWith("/chat"));
    await taskbar.getByRole("button",{name:"显示管理台"}).click();
    await until("return home",()=>new URL(main.url()).pathname==="/desktop");
    report.stage.sameWindow=true;
    report.stage.unchangedBounds=true;
    // Use only the temporary application profile. No model review or software mount.
    const proactiveButton=name=>main.getByRole("button",{name,exact:true});
    await proactiveButton("小涟动态").click();
    await main.getByLabel("写点动态").fill("今天的进展保存在本机");
    await proactiveButton("发布动态").click();
    await proactiveButton("赞").first().click();
    await proactiveButton("评论").first().click();
    await main.getByLabel("评论内容").fill("本地测试评论");
    await proactiveButton("发表").click();
    await main.getByText("本地测试评论",{exact:false}).first().waitFor();
    await main.screenshot({path:join(output,"安装包动态.png"),animations:"disabled"});
    report.privateFeed=true;
    await proactiveButton("开启主动助手").click();
    const paDialog=main.getByRole("dialog");
    await paDialog.waitFor();
    await main.screenshot({path:join(output,"安装包主动设置.png"),animations:"disabled"});
    assert.equal(await paDialog.getByRole("switch",{name:"空闲复盘时使用模型",exact:true}).isChecked(),false);
    await proactiveButton("保存设置").click();
    await paDialog.waitFor({state:"hidden"});
    await proactiveButton("交给小涟").click();
    await paDialog.getByRole("textbox").fill("复查交付材料是否齐全");
    await proactiveButton("开始跟进").click();
    await proactiveButton("立即复盘").click();
    await proactiveButton("静音").click();
    await proactiveButton("恢复提醒").waitFor();
    await main.keyboard.press("Escape");
    await proactiveButton("暂停全部").click();
    await proactiveButton("恢复跟进").waitFor();
    await main.screenshot({path:join(output,"主动助手.png"),animations:"disabled"});
    await taskbar.getByRole("button",{name:"显示管理台"}).click();
    await until("return from proactive",()=>new URL(main.url()).pathname==="/desktop");
    report.proactive={created:true,reviewed:true,muted:true,paused:true};
    // Verify the daily plan with a disposable profile only.
    await taskbar.getByRole("button",{name:"今日计划",exact:true}).click();
    // Private desktop QA stays offline. Exercise the release WebView with fixed weather responses.
    await main.route("https://geocoding-api.open-meteo.com/v1/search?*",route=>route.fulfill({
      headers:{"access-control-allow-origin":"*"},json:{results:[{name:"成都",admin1:"四川",country:"中国",latitude:30.67,longitude:104.07}]}
    }));
    await main.route("https://api.open-meteo.com/v1/forecast?*",route=>route.fulfill({
      headers:{"access-control-allow-origin":"*"},json:{current:{time:"2026-12-15T09:00",temperature_2m:12,weather_code:1},
        daily:{temperature_2m_min:[7],temperature_2m_max:[16],precipitation_probability_max:[10]}}
    }));
    await proactiveButton("设置天气城市").click();
    await main.getByRole("searchbox",{name:"城市名称"}).fill("成都");
    await main.getByRole("dialog").getByRole("button",{name:"搜索",exact:true}).click();
    await main.getByRole("dialog").getByRole("button",{name:/成都/}).click();
    await main.getByText(/晴间多云/).waitFor();
    await proactiveButton("记录饮水 250 毫升").click();
    await proactiveButton("记录一次起身活动").click();
    await proactiveButton("编辑健康记录").click();
    await main.getByPlaceholder("未记录",{exact:true}).fill("7.5");
    await main.getByRole("dialog").getByRole("button",{name:"保存",exact:true}).click();
    await main.getByText("昨晚睡眠 7.5 小时",{exact:true}).waitFor();
    await main.screenshot({path:join(output,"今日生活-模拟天气.png"),animations:"disabled"});
    await proactiveButton("添加安排").click();
    await main.getByLabel("要做什么",{exact:true}).fill("核对设计稿");
    await proactiveButton("保存安排").click();
    await proactiveButton("安排").click();
    await proactiveButton("确认完成 核对设计稿").click();
    await proactiveButton("已完成 核对设计稿").waitFor();
    await proactiveButton("回顾").click();
    await main.getByText(/近 7 天完成 1 项/).waitFor();
    await main.screenshot({path:join(output,"今日计划.png"),animations:"disabled"});
    await main.getByText(/饮水 250 ml · 活动 1 次/).waitFor();
    await taskbar.getByRole("button",{name:"显示管理台"}).click();
    await until("return from daily plan",()=>new URL(main.url()).pathname==="/desktop");
    report.day={created:true,confirmed:true,reviewed:true,weatherFixture:true,healthLog:true};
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
