// Opt-in readback on the real desktop after an isolated run of this exact executable.
// The report contains geometry and counts only. No desktop names or screen pixels leave the WebView.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { openWidgetProxy } from "./desktop-widget-proxy.mjs";

const [flag, executable, isolatedReport, output, folderProbe] = process.argv.slice(2);
const report={status:"FAIL",physical:true};
let stage="isolated release verification";
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
async function until(read) {
  const deadline=Date.now()+20000;
  while(Date.now()<deadline){
    const result=await read();
    if(result)return result;
    await sleep(220);
  }
  throw new Error("readback timeout");
}

async function freePort() {
  const server=createServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const port=server.address().port;
  await new Promise(done=>server.close(done));
  return port;
}

const run=(file,args)=>JSON.parse(execFileSync(file,args.map(String),
  {encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","pipe"]}));
const probe=(...args)=>run("python",["-X","utf8",join(import.meta.dirname,"desktop-widget-physical.py"),...args]);

function readLayout() {
  const data=run(resolve(folderProbe),["--read-physical"]);
  assert.ok(data.status==="PASS" && data.physicalExplorer && data.readOnly);
  return {count:data.iconCount,autoArrange:data.autoArrange,coordinatesHash:data.positionFingerprint,
    sortingHash:createHash("sha256").update(JSON.stringify(data.sortColumns)).digest("hex")};
}

async function observe() {
  assert.equal(flag,"--authorized-readonly-explorer");
  const exe=resolve(executable);
  const prior=JSON.parse(await readFile(isolatedReport,"utf8"));
  const digest=createHash("sha256");
  for await (const data of createReadStream(exe)) digest.update(data);
  report.sha256=digest.digest("hex");
  assert.ok(prior.status==="PASS" && prior.binarySha256===report.sha256 && prior.native?.hits?.card);
  stage="stable foreground";
  const before=probe();
  assert.ok(before.explorer && before.foreground);
  await until(()=>{
    const current=probe();
    return current.foreground===before.foreground && current.idleMs>4000;
  });
  stage="initial layout";
  report.originalView=readLayout();
  const debug=await freePort(), port=await freePort();
  const profile=await mkdtemp(join(tmpdir(),"yilian-physical-widget-"));
  let app,main,proxy;
  const closeBoard=()=>main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("desktop_widget_set",{open:false}));
  const state=(...args)=>{
    const sample=probe(app.pid,...args);
    assert.ok(sample.ordinaryWindows.every(win=>!win.visible) && sample.foregroundPID!==app.pid);
    assert.equal(sample.foreground,before.foreground);
    return sample;
  };
  try {
    stage="private WebView startup";
    proxy=await openWidgetProxy(port,report);
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/KEY|TOKEN|SECRET|PASSWORD|^YILIAN_|^WEBVIEW2_|^VITE_/i.test(k))));
    Object.assign(env,{YILIAN_HOST:"127.0.0.1:"+port,YILIAN_DATA_DIR:join(profile,"data"),YILIAN_WORKSPACE:join(profile,"workspace"),
      APPDATA:join(profile,"roaming"),LOCALAPPDATA:join(profile,"local"),WEBVIEW2_USER_DATA_FOLDER:join(profile,"webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:proxy.args+debug});
    await mkdir(env.YILIAN_WORKSPACE);
    app=spawn(exe,[],{cwd:profile,env,windowsHide:true,stdio:"ignore"});
    const endpoint="http://127.0.0.1:"+debug;
    await until(async()=>{
      state();
      try {return (await fetch(endpoint+"/json/version")).ok;}catch{return false;}
    });
    const browser=await chromium.connectOverCDP(endpoint);
    const pages=()=>browser.contexts()[0].pages();
    main=await until(()=>pages().find(p=>p.url().includes("tauri.localhost")&&!p.url().includes("/floating/")));
    const widget=await until(()=>pages().find(p=>p.url().includes("/floating/desktop-widget")));
    stage="desktop item count";
    await widget.locator('.dw-workbench[data-mode="simple"]').waitFor({timeout:15000});
    report.surfaceCount=await widget.evaluate(async()=>{
      const items=await window.__TAURI_INTERNALS__.invoke("desktop_surface_icons");
      return items.length;
    });
    stage="managed icon and native button regions";
    report.attached=await until(async()=>{
      const sample=await widget.evaluate(()=>{
        const root=document.querySelector('.dw-workbench[data-mode="simple"]');
        if(!root||root.querySelector(".dw-page-rail,.dw-finish"))return null;
        const points={};
        function add(key,node) {
          if(!node)return;
          const rect=node.getBoundingClientRect();
          const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
          if(rect.width>0 && rect.height>0 && x>=0 && x<innerWidth && y>=0 && y<innerHeight)
            points[key]=[x,y];
        }
        const cards=[...root.querySelectorAll('article[data-card^="win-"]')];
        const buttons=cards.map(c=>c.querySelector(".dw-open-card")).filter(Boolean);
        const visible=buttons.filter(node=>{
          const r=node.getBoundingClientRect();
          return r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight&&r.width>0&&r.height>0;
        });
        add("clock",root.querySelector("[data-card=clock]"));
        add("firstIcon",visible[0]);
        add("middleIcon",visible[Math.floor(visible.length/2)]);
        add("lastIcon",visible.at(-1));
        return {managed:root.dataset.managedIcons==="true",rendered:cards.length,buttons:buttons.length,
          visible:visible.length,points,scale:devicePixelRatio};
      });
      const native=sample?state(JSON.stringify(sample)):state();
      if(!sample||!native.attached||!native.directlyAttached||!native.visible||native.cloaked)return;
      if(report.surfaceCount>0 && (!sample.managed||!sample.buttons||!sample.visible))return;
      const hits=native.domCentersInNativeRegion;
      if(!hits||!Object.keys(hits).length||!Object.values(hits).every(Boolean))return;
      return {...sample,centersInsideRegion:hits,regionType:native.regionType,visible:true,directlyAttached:true};
    });
    stage="release desktop surface";
    await closeBoard();
    await until(()=>!state().attached);
    report.componentClosed=true;
    report.status="PASS";
  } finally {
    if(main&&!report.componentClosed) await closeBoard().catch(()=>{});
    if(app&&app.exitCode===null&&app.signalCode===null) {
      const exited=once(app,"exit");
      app.kill();
      await exited;
    }
    proxy?.close();
    const owned=await realpath(profile);
    if(dirname(owned).toLowerCase()===(await realpath(tmpdir())).toLowerCase() && basename(owned).startsWith("yilian-physical-widget-")) {
      await rm(owned,{recursive:true,force:true,maxRetries:12,retryDelay:250});
      report.temporaryProfileRemoved=true;
    }
    const after=app?probe(app.pid):probe();
    report.foregroundUnchanged=before.foreground===after.foreground;
    report.detachedAfterExit=!after.attached;
    report.finalView=readLayout();
    report.desktopIconsAndSortUnchanged=JSON.stringify(report.originalView)===JSON.stringify(report.finalView);
    if(!report.foregroundUnchanged||!report.detachedAfterExit||!report.desktopIconsAndSortUnchanged||!report.temporaryProfileRemoved)
      report.status="FAIL";
  }
}

try {await observe();}
catch {report.status="FAIL";report.failedStage=stage;}
if(output && flag==="--authorized-readonly-explorer") await writeFile(output,JSON.stringify(report,null,2)+"\n");
if(report.status!=="PASS")process.exitCode=1;
