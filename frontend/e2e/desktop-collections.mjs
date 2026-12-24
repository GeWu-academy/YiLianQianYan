// Interactive desktop + synthetic shortcuts and muted generated audio. No local profiles.
import {chromium} from "playwright-core";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {mkdir} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join,resolve} from "node:path";
const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]??"../target/studio-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__collection.tsx"></script></html>';
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import DesktopWorkbench from "/src/surfaces/desktop/DesktopWorkbench";
import {buildScene,collections} from "/src/surfaces/desktop/sceneLayout";
import {defaultAppearance} from "/src/surfaces/desktop/desktopAppearance";
import {clearRemovedScenes} from "/src/surfaces/desktop/sceneRemoval";
import "/src/index.css";
applyThemeToDom(DEFAULT_THEME,"light");
document.body.style.setProperty("background",'#073069 url("/backgrounds/halo.png") center/cover',"important");
const kind=location.search.slice(1);
const scene=collections.find(s=>s.id===(kind==="room"?"arcade":kind));
const original={version:4,pages:[{id:"home",name:"首页",cards:[],groups:[]}]};
const names=["潮汐信号","风与远山","暮色列车","云端航线","沙洲","星轨"];
if(kind==="mix")names.push("笔记","文件","音乐","画板","日历","相册","视频","浏览器");
if(kind==="room")for(let n=7;n<=35;n++)names.push((n>26?"快捷入口 ":"星际旅途 ")+n);
const shortcuts=names.map((title,i)=>({id:"1-"+String(i+1).padStart(16,"0"),title,status:"本地快捷方式"}));
const layout=JSON.parse(localStorage.getItem(kind)||"null")||(kind==="mix"?original:buildScene(original,0,scene,null).layout);
if(kind==="room"&&layout.pages.length===2){
 const shelf=layout.pages[1];
 shortcuts.slice(0,26).forEach((e,i)=>shelf.cards.push({kind:"game",id:"poster-"+i,x:i%7*3,y:2+Math.floor(i/7)*4,w:3,h:4,resource_id:e.id}));
 const pins=[8,17,21,25].map((n,i)=>({kind:"game",id:"win-"+shortcuts[n].id,resource_id:shortcuts[n].id,x:i,y:5,w:1,h:2}));
 const apps=shortcuts.slice(26).map((e,i)=>({kind:"application",id:"win-"+e.id,resource_id:e.id,x:i%3+8,y:5+Math.floor(i/3),w:1,h:1}));
 layout.pages.push({name:"游戏",id:"personal",groups:[],cards:[{id:"clock",kind:"clock",w:4,h:2,x:7,y:1},...pins,...apps]});
}
localStorage.setItem(kind,JSON.stringify(layout));
const page=layout.pages.at(-1);
if(kind==="apps")page.cards.slice(0,3).forEach((card,i)=>{card.shortcuts=shortcuts.slice(i,i+4).map(s=>s.id)});
const scope=kind==="room"?"game-test":kind==="mix"?"mixed-test":"qa";
localStorage.setItem("yilian.desktop.page."+scope,page.id);
localStorage.setItem("yilian.desktop.appearance."+scope,JSON.stringify({...defaultAppearance,backgrounds:{[page.id]:scene?.backdrop}}));
let current={layout,scope,revision:1,low_memory:false,catalog:{approvals:[],workspaces:[{id:"ws",title:"学习空间",status:"active"}],conversations:[{id:"conv",title:"学习",status:"idle"}],covers:[],shortcuts}};
if(kind==="mix"){
  const upcoming=["整理周报","完成课程答辩","复核设计稿","准备展示素材"].map((title,i)=>{
    const date="2026-12-"+[20,21,24,27][i];
    return {id:String(i),title,deadline:date,date,deadline_only:true,before:false,start:null,minutes:0};
  });
  current.agenda={date:"2026-12-20",today:[],upcoming,deferred:[],revision:1,done:2};
}
window.calls=[];
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
window.cleanup=()=>clearRemovedScenes(scope,current.layout,original);
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"desktop-widget"},currentWebview:{label:"desktop-widget"}},transformCallback:()=>1,
  invoke:async(cmd,args)=>{
    if(cmd==="desktop_workbench_glass"&&window.testPalette)return window.testPalette.buffer;
    if(cmd==="desktop_surface_icons")return kind==="room"?shortcuts.map((e,i)=>({...e,steam:i<26})):[];
    if(cmd==="desktop_shortcut_open"){if(window.failLaunch)throw new Error("测试启动失败");window.calls.push(args.id);return;}
    if(cmd==="desktop_workbench_request"&&args.operation==="save"){
      if(window.block)throw new Error("测试保存失败");
      localStorage.setItem(kind,JSON.stringify(args.payload.layout));
      current={...current,revision:current.revision+1,layout:args.payload.layout};
      return current;
    }
    if(cmd==="desktop_steam_cover"||cmd==="desktop_shortcut_icon"){
      const i=(Number(args.id.slice(2))-1)%6;
      if(cmd==="desktop_steam_cover")throw new Error("no cover");
      const canvas=document.createElement("canvas");canvas.width=canvas.height=96;
      const c=canvas.getContext("2d");c.fillStyle=["#1ba3ac","#c34579","#7958de","#157472","#b87033","#4458ac"][i];
      c.beginPath();c.roundRect(0,0,96,96,22);c.fill();c.fillStyle="#fff";c.font="44px sans-serif";c.textAlign="center";c.fillText(["◉","△","✧","✈","◈","☾"][i],48,63);
      return (await new Promise(resolve=>canvas.toBlob(resolve))).arrayBuffer();
    }
    if(cmd==="plugin:event|listen")return 1;
  }};
const root=createRoot(document.getElementById("root"));
function paint(){root.render(<MemoryRouter><div className="dw-desktop-surface"><DesktopWorkbench snapshot={current} visible monitors={[]} monitorId={null} accept={snap=>{current=snap;paint()}} refresh={async()=>{}} loadShortcuts={()=>{}} shortcutError="" transportError=""/></div></MemoryRouter>)}
window.missing=()=>{current={...current,catalog:{...current.catalog,shortcuts:[]}};paint();};
paint();`;
const server=await createServer({root,logLevel:"error",server:{host:"127.0.0.1",port:0,hmr:false,watch:null},plugins:[{
  name:"collection-demo",resolveId(id){if(id==="/__collection.tsx")return id;},load(id){if(id==="/__collection.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith("/__demo"))return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));});}
}]});
let browser;
try{
  await server.listen();
  const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath,headless:true,args:["--mute-audio","--disable-audio-output"]});
  const p=await browser.newPage({viewport:{width:1386,height:790}});
  const errors=[];
  p.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
  p.setDefaultTimeout(15000);
  const open=async kind=>{
    await p.setViewportSize({width:1386,height:790});
    await p.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__demo?"+kind);
    await p.locator(kind==="mix"?'.dw-scroll[data-page="home"]':kind==="room"?'.dw-scroll[data-page="personal"]':'[data-scene="'+kind+'"]').waitFor();
  };
  const button=(name)=>p.getByRole("button",{name,exact:true});
  const shot=async name=>{await p.waitForTimeout(350);await p.screenshot({path:join(out,name+".png"),animations:"disabled"})};
  const widths=async kind=>{
    for(const [width,height] of [[960,640],[800,600],[640,480],[390,844]]){
      await p.setViewportSize({width,height});await p.waitForTimeout(185);
      if(width===390)await shot(kind+"-narrow");
      const overflow=await p.evaluate(()=>[...document.querySelectorAll(".md-desk,.media-head,.media-foot,.media-glass,.dw-scroll")].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className));
      assert.deepEqual(overflow,[],kind+width+" horizontal overflow");
    }
    await p.setViewportSize({width:1386,height:790});
  };
  if(process.argv.includes("--glass")){
    const {verifyDesktopTransparency}=await import("./desktop-transparency.mjs");
    await verifyDesktopTransparency({p,open,shot,out});
    assert.deepEqual(errors,[]);
  }else{
  await open("mix");
  const {exerciseMixedWidgets}=await import("./mixed-widgets.mjs");
  await exerciseMixedWidgets({p,button,shot,root});
  assert.deepEqual(errors,[]);
  if(!process.argv.includes("--mixed-only")){
  await open("album");
  await button("查看照片 湖畔").waitFor();
  await shot("album");await widths("album");
  await button("查看照片 花野").click();await p.keyboard.press("ArrowRight");
  await p.getByText(/3 \/ 6.*赤岩/).waitFor();await p.keyboard.press("Escape");
  await button("开始轮播").click();await button("暂停轮播").click();await button("返回拼贴").click();
  const photos=["halo","daylight","night"].map(n=>join(root,"public","backgrounds",n+".png"));
  const input=p.locator('input[aria-label="选择本机照片"]');
  await input.setInputFiles(photos);
  await button("查看照片 halo.png").click();
  await button("后移照片").click();
  await p.getByText(/2 \/ 3.*halo/).waitFor();
  await p.reload();
  await button("查看照片 daylight.png").waitFor();
  assert.equal(await p.locator("[data-thumb]").first().getAttribute("aria-label"),"查看照片 daylight.png");
  await button("查看照片 night.png").click();
  await button("移除照片").click();await button("取消").click();
  await button("移除照片").click();await button("移除").click();
  await p.getByText(/2 \/ 2/).waitFor();
  await button("返回拼贴").click();
  await input.setInputFiles({name:"broken.png",mimeType:"image/png",buffer:Buffer.from("invalid")});
  await p.getByRole("alert").waitFor();assert.equal(await p.locator("[data-thumb]").count(),2);
  await p.evaluate(()=>window.cleanup());await p.reload();await button("查看照片 湖畔").waitFor();
  console.log("album imported, reordered, persisted, removed, bad file, cleanup PASS");
  await open("arcade");
  await button("管理游戏").click();
  const boxes=p.getByRole("dialog").getByRole("checkbox");
  for(let i=0;i<6;i++)await boxes.nth(i).check();
  await button("保存游戏架").click();
  await p.locator(".gs-line").waitFor();
  await shot("shelf-updated");
  console.log("geometry",await p.locator(".gs-line").evaluate(el=>[el.clientWidth,el.scrollWidth,...Array.from(el.children,c=>c.clientWidth)]));
  await p.setViewportSize({width:750,height:680});
  await button("下一组游戏").click();
  await p.waitForFunction(()=>document.querySelector(".gs-line").scrollLeft>2);
  await button("上一组游戏").click();
  await p.waitForFunction(()=>document.querySelector(".gs-line").scrollLeft<2);
  await p.setViewportSize({width:1386,height:790});
  await button("启动 潮汐信号").click();
  assert.deepEqual(await p.evaluate(()=>window.calls),["1-0000000000000001"]);
  await button("设置封面 风与远山").click();
  await p.locator('input[aria-label="选择游戏封面"]').setInputFiles(photos[0]);
  await p.locator(".gs-line .dw-game-cover").waitFor();
  await button("前移游戏").click();
  await p.reload();
  await p.locator(".gs-line .dw-game-cover").waitFor();
  assert.equal(await p.locator(".gs-launch").first().getAttribute("aria-label"),"启动 风与远山");
  await shot("arcade");await widths("arcade");
  await button("设置封面 风与远山").click();await button("恢复默认封面").click();
  await p.locator(".gs-line .dw-game-cover").waitFor({state:"detached"});
  await p.evaluate(()=>window.missing());
  await p.locator(".gs-launch:disabled").first().waitFor();
  await button("管理游戏").click();await button("移除已失效的快捷方式").click();await button("保存游戏架").click();
  await button("选择游戏").waitFor();
  console.log("arcade selection, target, custom and missing cover, order, reopen, missing and remove PASS");
  await open("room");
  const rail=p.locator(".gs-line");
  await rail.waitFor();
  assert.equal(await p.locator(".dw-selector").count(),0);
  assert.equal(await p.locator(".gs-launch").count(),26);
  assert.equal(await p.locator(".gs-rail button").count(),9);
  assert.equal(await p.locator(".gs-companion time").count(),1);
  assert.deepEqual((await p.locator(".gs-launch strong").allInnerTexts()).slice(0,4),[9,18,22,26].map(n=>"星际旅途 "+n));
  const selected=()=>p.locator(".gs-launch strong").first().innerText();
  await p.mouse.move(20,20);
  const poster=p.locator(".gs-poster").first(),sibling=p.locator(".gs-poster").nth(1);
  const baseBox=await poster.boundingBox(),neighbor=await sibling.boundingBox();
  await poster.hover();
  await p.waitForTimeout(430);
  const zoom=await poster.boundingBox();
  assert(zoom.width>baseBox.width*1.09&&zoom.height>baseBox.height*1.09);
  assert.deepEqual(await sibling.boundingBox(),neighbor);
  const lineBox=await rail.boundingBox();
  assert(zoom.x>=lineBox.x-1 && zoom.y>=lineBox.y-1 && zoom.y+zoom.height<=lineBox.y+lineBox.height+1);
  assert.equal(await poster.locator(".gs-launch").getAttribute("title"),null);
  await shot("cover-hover");
  await p.mouse.move(20,20);await p.waitForTimeout(320);
  assert.deepEqual(await poster.boundingBox(),baseBox);
  await p.emulateMedia({reducedMotion:"reduce"});
  await poster.hover();await p.waitForTimeout(45);
  assert((await poster.boundingBox()).width>baseBox.width*1.09);
  assert.equal(await poster.evaluate(el=>el.getAnimations().length),0);
  await p.mouse.move(20,20);
  assert.deepEqual(await poster.boundingBox(),baseBox);
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.mouse.move(20,20);
  console.log("PASS full poster hover with stable sibling, no tooltip, no clipping and reduced-motion",baseBox.width,zoom.width);
  await rail.hover();await p.mouse.wheel(0,650);
  await p.waitForFunction(()=>document.querySelector(".gs-line").scrollLeft>300);
  await p.locator(".gs-launch").nth(3).focus();await p.keyboard.press("End");
  assert.equal(await p.locator(".gs-launch").last().evaluate(el=>el===document.activeElement),true);
  await p.keyboard.press("Home");
  const field=p.getByRole("textbox",{name:"筛选游戏"});
  await field.fill("风与远山");
  assert.equal(await p.locator(".gs-launch").count(),1);
  await p.evaluate(()=>window.failLaunch=true);
  await button("启动 风与远山").click();await p.getByText(/测试启动失败/).first().waitFor();
  await p.evaluate(()=>window.failLaunch=false);
  await button("清空筛选").click();assert.equal(await selected(),"星际旅途 9");
  await button("启动 风与远山").click();
  await p.waitForFunction(()=>document.querySelector(".gs-launch strong").innerText==="风与远山");
  await button("置顶 暮色列车").click();
  assert.equal(await selected(),"暮色列车");
  await p.reload();await rail.waitFor();assert.equal(await selected(),"暮色列车");
  await shot("game-room");await widths("game-room");
  await button("取消置顶 暮色列车").click();assert.equal(await selected(),"风与远山");
  await p.getByRole("combobox",{name:"游戏排序"}).selectOption("manual");assert.equal(await selected(),"潮汐信号");
  assert.equal(await p.locator(".gs-launch").count(),26);
  console.log("PASS personal game room: 26 posters, 4 existing picks, 9 shortcuts, wheel, Home/End, search, failed/successful launch, pins, manual order, persistence");
  await open("apps");
  await p.locator(".dw-slot").first().waitFor();
  for(const [index,name] of [[1,"列表"],[2,"图标"]]){
    await button("展开应用容器").nth(index).click();
    await button(name).click();
    await p.keyboard.press("Escape");
    await p.getByRole("dialog",{name:"应用容器"}).waitFor({state:"detached"});
  }
  await p.reload();
  for(const mode of ["grid","list","icon"])await p.locator('[data-container-view="'+mode+'"]').first().waitFor();
  await p.waitForFunction(()=>document.querySelectorAll(".dw-slot img").length>=4);
  await shot("apps");await widths("apps");
  await open("music");await p.locator(".mv-pick:enabled").waitFor();
  const {wave}=await import("./fixture-audio.mjs");
  await p.locator('input[aria-label="选择本地音乐文件"]').setInputFiles(wave("蓝色潮汐.wav"));
  await button("播放音乐").click();
  await p.waitForFunction(()=>Number(document.querySelector(".dw-motion-wall")?.style.getPropertyValue("--music-energy"))>0);
  await shot("music");await widths("music");
  await button("暂停音乐").click();
  await p.waitForFunction(()=>!document.querySelector(".dw-motion-wall")?.style.getPropertyValue("--music-energy"));
  assert.deepEqual(errors,[]);
  console.log("PASS all media integration and 5 viewport widths");
  }
  }
}finally{await browser?.close();await server.close()}
