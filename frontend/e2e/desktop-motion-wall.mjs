// Isolated two-page exercise. The host, wallpaper applications, and battery
// are fixtures; there is no native invocation or access to the Windows desktop.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {createServer} from "vite";
import {chromium} from "playwright-core";

const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]??"../target/motion-wall-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__wall.tsx"></script></html>';
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {ThemeProvider} from "/src/theme";
import DesktopThemeSettings from "/src/surfaces/desktop/DesktopThemeSettings";
import DesktopWorkbench from "/src/surfaces/desktop/DesktopWorkbench";
import {defaultAppearance} from "/src/surfaces/desktop/desktopAppearance";
import "/src/index.css";
const root=createRoot(document.getElementById("root"));
const pages=["home","studio-night-1","studio-halo-2","studio-music-3"].map((id,i)=>({
  id,name:["首页","静夜","光屿","音乐"][i],cards:[{id:id+"-clock",kind:"clock",x:14,y:2,w:4,h:2}],groups:[]
}));
const layout={version:4,pages};
const snapshot={layout,scope:"wall",revision:1,low_memory:false,catalog:{approvals:[],conversations:[],workspaces:[],covers:[]}};
window.calls=[];
const battery=Object.assign(new EventTarget(),{charging:true,level:0.9});
window.charge=(charging,level)=>{Object.assign(battery,{charging,level});battery.dispatchEvent(new Event("levelchange"));};
Object.defineProperty(navigator,"getBattery",{value:()=>Promise.resolve(battery)});
if(location.search==="?settings"){
  window.__TAURI_INTERNALS__={invoke:async(cmd,params)=>{
    if(cmd==="desktop_workbench_request"&&params.operation==="snapshot")return snapshot;
    if(cmd==="desktop_workbench_monitors")return {open:true,visible:true,activeMonitorId:"fixture",monitors:[{id:"fixture"}]};
    if(cmd==="desktop_wallpaper_status")return {
      monitors:[{id:"one",label:"显示器 1",path:"示例图片"}],
      providers:[{id:"wallpaper_engine",running:true,commandAvailable:true,version:"1.0"},{id:"lively",running:false,commandAvailable:false,version:null}],
    };
    if(cmd==="desktop_wallpaper_playback"){window.calls.push(params);return;}
    throw new Error("Unexpected command "+cmd);
  }};
  root.render(<ThemeProvider><div style={{maxWidth:550,margin:"auto",padding:12}}><DesktopThemeSettings/></div></ThemeProvider>);
}else{
  localStorage.setItem("yilian.desktop.appearance.wall",JSON.stringify({...defaultAppearance,backgrounds:{"studio-night-1":"night","studio-halo-2":"halo","studio-music-3":"night"}}));
  localStorage.setItem("yilian.desktop.page.wall",location.search.slice(1));
  window.paint=(visible=true,low=false)=>root.render(<ThemeProvider><MemoryRouter><div className="dw-desktop-surface">
    <DesktopWorkbench visible={visible} snapshot={{...snapshot,low_memory:low}} monitorId={null} monitors={[]} transportError=""
      accept={()=>{}} refresh={async()=>{}} loadShortcuts={()=>{}} shortcutError=""/>
    </div></MemoryRouter></ThemeProvider>);
  window.paint();
}
`;
const server=await createServer({root,server:{host:"127.0.0.1",port:49318,strictPort:false,hmr:false,watch:null},logLevel:"error",plugins:[{name:"wall-test",
  resolveId(id){if(id==="/__wall.tsx")return id;},
  load(id){if(id==="/__wall.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
    if(!req.url.startsWith("/__motion"))return next();
    res.setHeader("Content-Type","text/html");
    res.end(await s.transformIndexHtml(req.url,html));
  });}
}]});
let browser;
try{
  await server.listen();
  const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath:exe,headless:true});
  const port=server.httpServer.address().port;
  const base="http://127.0.0.1:"+port+"/__motion?";
  const context=await browser.newContext({viewport:{width:1080,height:612}});
  const settings=await context.newPage(), board=await context.newPage(),errors=[];
  for(const page of [settings,board]) {
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(40000);
    page.on("pageerror",e=>{console.error(e.message);errors.push(e.message);});
    await page.route(url=>url.origin!==new URL(base).origin,r=>r.abort());
  }
  const go=async(id)=>{await board.goto(base+id);await board.locator('.dw-scroll[data-page="'+id+'"]').waitFor();};
  const toggle=(label)=>settings.getByRole("button",{name:label,exact:true});
  const wall=board.locator(".dw-card > .dw-motion-wall");
  const expectPlaying=async on=>board.locator('.dw-motion-wall[data-playing="'+on+'"]').waitFor();
  await go("studio-night-1");
  await settings.goto(base+"settings");
  await toggle("局部流光").click();
  await expectPlaying(true);
  await toggle("暮光紫").click();
  await board.locator('.dw-motion-wall[data-wall-color="lilac"]').waitFor();
  const matrix=()=>wall.locator(".mw-band").first().evaluate(n=>getComputedStyle(n).transform);
  const m1=await matrix();
  await board.waitForTimeout(300);
  assert.notEqual(await matrix(),m1);
  await board.screenshot({path:join(out,"lilac.png")});
  const opacity=()=>wall.locator(".mw-pulse").evaluate(n=>Number(getComputedStyle(n).opacity));
  const dim=await opacity();
  await wall.evaluate(el=>el.style.setProperty("--music-energy","1"));
  await board.waitForTimeout(300);
  assert(await opacity()>dim+.3);
  await toggle("暂停流光").click();
  await expectPlaying(false);
  const still=await matrix();
  await board.waitForTimeout(350);
  assert.equal(await matrix(),still);
  assert.equal(await opacity(),dim);
  await board.reload();
  await expectPlaying(false);
  await toggle("继续流光").click();
  await expectPlaying(true);
  await board.emulateMedia({reducedMotion:"reduce"});await expectPlaying(false);
  await board.emulateMedia({reducedMotion:"no-preference"});await expectPlaying(true);
  await board.evaluate(()=>window.charge(false,.15));await expectPlaying(false);
  await board.evaluate(()=>window.charge(true,.15));await expectPlaying(true);
  await board.evaluate(()=>window.paint(false));await expectPlaying(false);
  await board.evaluate(()=>window.paint(true,true));await expectPlaying(false);
  await board.evaluate(()=>window.paint(true,false));await expectPlaying(true);
  await toggle("原生玻璃").click();
  await board.locator(".dw-motion-wall").waitFor({state:"detached"});
  await board.locator('.dw-workbench[data-desktop-private-page="false"]').waitFor();
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  await go("studio-halo-2");
  await board.locator('.dw-workbench[data-desktop-private-page="false"]').waitFor();
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  await go("studio-music-3");
  for(const target of [".md-desk",".dw-card"])await board.locator(target+' > .dw-motion-wall[data-playing="true"]').waitFor();
  assert.equal(await board.locator(".dw-workbench > .dw-page-wall,.dw-scroll > .dw-page-wall").count(),0);
  await go("studio-night-1");
  await board.locator('.dw-workbench[data-desktop-private-page="false"]').waitFor();
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  await settings.locator('select').first().selectOption("studio-night-1");
  await toggle("组件底图").click();
  await board.locator('.dw-workbench[data-backdrop="night"]').waitFor();
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  assert.equal(await board.locator(".dw-card > .dw-widget-image").count(),1);
  await go("home");
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  await settings.locator("select").first().selectOption("studio-night-1");
  await toggle("局部流光").click();
  assert.equal(await board.locator(".dw-page-wall").count(),0);
  await settings.getByText(/Lively Wallpaper/).waitFor();
  assert.equal(await toggle("白昼壁纸").isDisabled(),true);
  assert.deepEqual(await settings.evaluate(()=>window.calls),[]);
  await toggle("暂停").click();
  await toggle("取消").click();
  assert.deepEqual(await settings.evaluate(()=>window.calls),[]);
  await toggle("暂停").click();
  await toggle("确认").click();
  assert.deepEqual(await settings.evaluate(()=>window.calls),[{provider:"wallpaper_engine",play:false}]);
  for(const width of [1386,960,800,640,390]){
    await settings.setViewportSize({width,height:740});
    await settings.evaluate(()=>document.documentElement.style.fontSize="19px");
    assert(await settings.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  await settings.screenshot({path:join(out,"settings.png"),fullPage:true});
  assert.deepEqual(errors,[]);
  console.log("PASS motion, pause/reload, music, hidden, power, reduced motion, page isolation, native layer removal, confirmation, 5 widths; mock IPC");
}finally{await browser?.close();await server.close();}
