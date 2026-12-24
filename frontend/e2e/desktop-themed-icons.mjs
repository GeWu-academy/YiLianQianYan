// Render the workbench, scan hook and region publisher together. The mock
// supplies only synthetic shell items and cannot see the physical desktop.
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {createServer} from "vite";
import {existsSync} from "node:fs";
import {mkdir} from "node:fs/promises";
import {join,resolve} from "node:path";
const out=resolve(process.argv[2]??"../target/icon-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__icons.tsx"></script></html>';
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import DesktopWorkbench from "/src/surfaces/desktop/DesktopWorkbench";
import DesktopIconMode from "/src/surfaces/desktop/DesktopIconMode";
import {useDesktopRegions} from "/src/surfaces/desktop/useDesktopRegions";
import "/src/index.css";
applyThemeToDom(DEFAULT_THEME,"light");
document.body.style.setProperty("background",'#092654 url("/backgrounds/halo.png") center/cover',"important");
const key="yilian.surface.fixture";
const root=createRoot(document.getElementById("root"));
const seeds=["此电脑","文档","编辑器","音乐","学习空间","阅读","工作笔记","游戏","图片","下载","工具箱","演示","设计","对话","表格","归档","浏览器","剪辑"];
const entries=seeds.map((title,i)=>({id:"4-"+String(i+1).padStart(16,"0"),title,status:"桌面项目",steam:i===7}));
const home={id:"home",name:"原布局",groups:[],cards:[
  {id:"clock",kind:"clock",x:14,y:1,w:4,h:2},
  {id:"group",kind:"grid",x:15,y:5,w:3,h:3,shortcuts:entries.slice(1,4).map(i=>i.id)},
  {id:"win-"+entries[1].id,resource_id:entries[1].id,kind:"application",x:7,y:1,w:1,h:1},
  {id:"win-"+entries[0].id,resource_id:entries[0].id,kind:"application",x:0,y:0,w:1,h:1},
]};
const snapshot={revision:2,scope:"fixture",low_memory:false,layout:{version:4,pages:[home,{id:"blank",name:"空白",groups:[],cards:[]}]},
catalog:{approvals:[],workspaces:[],conversations:[],covers:[],shortcuts:entries.slice(1,4)}};
window.events=[];window.opened=[];window.fail=false;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"desktop-widget"},currentWebview:{label:"desktop-widget"}},transformCallback:()=>1,
  invoke:async(cmd,args)=>{
    if(cmd==="plugin:event|listen")return 1;
    if(cmd==="desktop_surface_icons"){
      if(window.fail==="scan")throw new Error("unavailable");
      if(window.fail==="empty")return [];
      return entries;
    }
    if(cmd==="desktop_workbench_regions"){
      if(args.privatePage)throw new Error("unexpected wallpaper replacement");
      window.latest=args;window.events.push(args.managedIcons);
      if(args.managedIcons&&window.fail==="clip")throw new Error("test fixture declined a mask");
      return;
    }
    if(cmd==="desktop_shortcut_open"){window.opened.push(args.id);return;}
    if(cmd==="desktop_steam_cover")throw new Error("no fixture poster");
    if(cmd==="desktop_shortcut_icon"){
      const n=Number(args.id.slice(2))-1;
      const c=document.createElement("canvas");c.width=96;c.height=96;
      const g=c.getContext("2d");
      const color=g.createLinearGradient(0,0,60,94);color.addColorStop(0,["#4abbea","#feac66","#9f8cff","#5bdfbc"][n%4]);color.addColorStop(1,["#2744bf","#d54145","#6b39d0","#00777b"][n%4]);
      g.fillStyle=color;g.beginPath();g.roundRect(0,0,96,96,24);g.fill();g.fillStyle="#fff";g.font="bold 47px Segoe UI";g.textAlign="center";g.fillText(String.fromCharCode(65+n),48,64);
      return (await new Promise(r=>c.toBlob(r))).arrayBuffer();
    }
  }};
function App(){
  const surface=React.useRef(null);
  useDesktopRegions(surface,true);
  return <div ref={surface} className="dw-desktop-surface"><DesktopWorkbench snapshot={snapshot} visible monitorId={"demo"} monitors={[{id:"demo"}]}
   transportError="" accept={()=>{}} refresh={async()=>{}} loadShortcuts={()=>{}} shortcutError=""/></div>
}
root.render(location.search==="?control"?<DesktopIconMode scope="fixture"/>:<MemoryRouter><App/></MemoryRouter>);`;
const server=await createServer({root:resolve(import.meta.dirname,".."),logLevel:"error",server:{host:"127.0.0.1",port:0,hmr:false,watch:null},plugins:[{
  name:"icons-fixture",resolveId(id){if(id==="/__icons.tsx")return id;},load(id){if(id==="/__icons.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith("/__icon-test"))return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));});}
}]});
let browser;
try{
  await server.listen();
  const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath,headless:true});
  const context=await browser.newContext({viewport:{width:1386,height:790}});
  const p=await context.newPage(),controls=await context.newPage();
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const base="http://127.0.0.1:"+server.httpServer.address().port+"/__icon-test";
  await p.goto(base);await controls.goto(base+"?control");
  const toggle=controls.getByRole("switch",{name:"美化桌面图标"});
  const tiles=p.locator('[data-card^="win-"]');
  async function ready(active){
    await p.waitForFunction(v=>window.events?.at(-1)===v&&document.querySelector(".dw-workbench")?.dataset.managedIcons===String(v),active);
    assert.equal(await tiles.count(),active?15:0);
    assert.equal(await p.locator("[data-slot-id]").count(),3);
    assert.equal(await p.locator(".dw-workbench>.dw-page-wall").count(),0);
  }
  await ready(true);
  await p.waitForFunction(()=>document.querySelectorAll('[data-card^="win-"] img').length===15);
  assert.equal(await p.locator('[data-card="win-4-0000000000000002"]').count(),0);
  assert(await p.locator('[data-card="win-4-0000000000000001"]').evaluate(el=>el.dataset.iconTile==="glass"));
  await p.screenshot({path:join(out,"icon-home.png"),animations:"disabled"});
  const tile=tiles.nth(1);
  const button=tile.locator(".dw-open-card");
  const img=tile.locator(".dw-shortcut-icon");
  const initial=await img.boundingBox(),hit=await button.boundingBox(),neighbor=await tiles.nth(2).boundingBox();
  await p.bringToFront();await button.hover();
  await p.waitForTimeout(360);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const grown=await img.boundingBox();
  const bounds=await tile.boundingBox();
  const title=await tile.locator(".dw-card-title").boundingBox();
  console.log("hover",JSON.stringify({initial,grown,bounds,title}));
  assert(grown.width>initial.width*1.15);
  assert.deepEqual(await button.boundingBox(),hit);
  assert.deepEqual(await tiles.nth(2).boundingBox(),neighbor);
  await p.screenshot({path:join(out,"icon-hover.png")});
  await p.mouse.move(2,2);await p.waitForTimeout(350);
  assert(Math.abs((await img.boundingBox()).width-initial.width)<.5);
  await p.emulateMedia({reducedMotion:"reduce"});
  await button.hover();await p.waitForTimeout(40);
  assert((await img.boundingBox()).width>initial.width*1.15);
  assert.equal(await img.evaluate(el=>el.getAnimations().length),0);
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.mouse.move(3,3);
  assert.equal(await p.locator(".dw-selector,.dw-switch-menu").count(),0);
  const slot=p.locator(".dw-slot[data-slot-id]").first();
  const getArt=()=>slot.locator(".dw-slot-art").boundingBox();
  await p.bringToFront();const w=(await getArt()).width;await slot.hover();await p.waitForTimeout(390);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  console.log("slot",w,await slot.evaluate(el=>{
    const art=el.querySelector(".dw-slot-art"),r=el.getBoundingClientRect();return {
      styling:art.getAnimations().map(a=>[a.currentTime,a.playState,a.effect?.getTiming().duration]),animation:getComputedStyle(art).animationName,trans:getComputedStyle(art).transitionDuration,
      geometry:art.getBoundingClientRect().toJSON(),hover:el.matches(":hover"),transform:getComputedStyle(art).transform,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.className,
      motion:el.closest(".dw-workbench").dataset.motion,dragging:el.dataset.slotDragging,
    }}));
  assert((await getArt()).width>w*1.15);
  console.log("PASS hover zoom, stable target, neighbor, return and reduced motion");
  if(process.argv.includes("--record")){
    const clip=await browser.newContext({viewport:{width:1000,height:600},recordVideo:{dir:out,size:{width:1000,height:600}}});
    const sample=await clip.newPage();
    const video=sample.video();
    await sample.goto(base);
    await sample.waitForFunction(()=>document.querySelectorAll('[data-card^="win-"] img').length===15);
    await sample.evaluate(()=>{
      const cursor=document.createElement("i");
      Object.assign(cursor.style,{position:"fixed",display:"none",width:"12px",height:"12px",borderRadius:"50%",background:"#f9fafe",boxShadow:"0 0 0 2px #252d4aaa",pointerEvents:"none",zIndex:"1000"});
      document.body.appendChild(cursor);
      window.addEventListener("pointermove",e=>Object.assign(cursor.style,{display:"block",left:e.clientX+"px",top:e.clientY+"px"}));
    });
    const targets=sample.locator('[data-card^="win-"]');
    for(const target of [targets.nth(2),targets.nth(3),targets.nth(4),sample.locator(".dw-slot[data-slot-id]").first(),sample.locator(".dw-slot[data-slot-id]").nth(1)]){
      const box=await target.boundingBox();
      await sample.mouse.move(box.x+box.width*.65,box.y+box.height*.64,{steps:15});
      await sample.waitForTimeout(530);
    }
    await sample.mouse.move(360,450,{steps:15});await sample.waitForTimeout(500);
    await clip.close();await video.saveAs(join(out,"hover.webm"));await video.delete();
  }
  await p.getByRole("button",{name:"打开此电脑",exact:true}).click();
  assert.deepEqual(await p.evaluate(()=>window.opened),["4-0000000000000001"]);
  await toggle.uncheck();await ready(false);
  await p.reload();await ready(false);
  await toggle.check();await ready(true);
  const refresh=controls.getByRole("button",{name:"刷新图标"});
  for(const fail of ["scan","empty","clip"]){
    await p.evaluate(f=>{window.fail=f;},fail);
    if(fail==="clip"){await toggle.uncheck();await ready(false);await toggle.check();await controls.getByText("已保留系统图标，可刷新重试").waitFor();}
    else await refresh.click();
    await ready(false);
    await p.evaluate(()=>{window.fail=false;});await refresh.click();await ready(true);
  }
  for(const width of [1920,960,800,640,390]){
    await p.setViewportSize({width,height:width===1920?1080:790});
    await p.waitForTimeout(190);await ready(true);
  }
  await p.setViewportSize({width:1386,height:790});
  const pageKey="yilian.desktop.page.fixture";
  await controls.evaluate(key=>localStorage.setItem(key,"blank"),pageKey);
  await p.locator('.dw-scroll[data-page="blank"]').waitFor();
  await p.waitForFunction(()=>window.latest?.inputReady&&!window.latest.managedIcons&&window.latest.regions.length===0);
  const {openDesktopMenu}=await import("./desktop-mode-checks.mjs");
  await openDesktopMenu(p);
  await p.waitForFunction(()=>window.latest.menuOpen&&!window.latest.managedIcons);
  await p.keyboard.press("Escape");
  await p.waitForFunction(()=>!window.latest.menuOpen&&window.latest.inputReady);
  await p.reload();await ready(true);
  assert.equal(await p.locator(".dw-scroll").getAttribute("data-page"),"home");
  assert.equal(await p.evaluate(key=>localStorage.getItem(key),pageKey),"home");
  console.log("PASS empty layout leaves icons visible, menu works, restart selects original layout");
  assert.deepEqual(errors,[]);
  console.log("PASS 18 shell items, 15 themed tiles + 3 grouped; no duplicate, target, toggle/reload, scan, empty, mask failure, refresh and 6 sizes");
}finally{await browser?.close();await server.close()}
