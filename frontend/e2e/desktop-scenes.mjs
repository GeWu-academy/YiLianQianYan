// Render the production desktop with a disposable catalog and a synthetic plan.
import assert from "node:assert/strict";
import {createServer} from "vite";
import {chromium} from "playwright-core";
import {resolve,join} from "node:path";
import {existsSync} from "node:fs";
import {mkdir} from "node:fs/promises";
const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]??"../target/luce-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__scenes.tsx"></script></html>';
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import DesktopWorkbench from "/src/surfaces/desktop/DesktopWorkbench";
import {buildScene,allScenes as scenes} from "/src/surfaces/desktop/sceneLayout";
import {defaultAppearance} from "/src/surfaces/desktop/desktopAppearance";
import "/src/index.css";
applyThemeToDom(DEFAULT_THEME,'light');
const start={version:4,pages:[{id:"first",name:"首页",cards:[],groups:[]}]};
const scene=scenes.find(s=>s.id===location.search.slice(1))||scenes[0];
const {page,layout}=buildScene(start,1,scene,null);
localStorage.setItem("yilian.desktop.page.demo",page.id);
localStorage.setItem("yilian.desktop.appearance.demo",JSON.stringify({...defaultAppearance,backgrounds:{[page.id]:scene.id}}));
// Test-only wallpaper underneath the transparent WebView. No application layer paints it.
document.body.style.setProperty("background",'#073069 url("/backgrounds/halo.png") center/cover', "important");
const names=["下午或晚上 · 自检工程实践，并完成所有任务","工程实践 · 检查记录表","复习机器学习","制作答辩演示文稿","整理项目素材"];
const upcoming=names.map((title,i)=>{const day="2026-12-"+[20,21,23,26,29][i];return {id:String(i),title,date:day,deadline:day,deadline_only:true,before:false,start:null,minutes:0};});
const snapshot={layout,scope:"demo",revision:2,low_memory:false,catalog:{approvals:[],workspaces:[{id:"ws",title:"学习空间",status:"active"}],conversations:[{id:"conv",title:"工程实践",status:"idle"}],covers:[],shortcuts:[]},agenda:{revision:1,date:"2026-12-20",today:[],upcoming,done:3}};
createRoot(document.getElementById("root")).render(<MemoryRouter><div className="dw-desktop-surface"><DesktopWorkbench snapshot={snapshot} visible monitors={[]} monitorId={null} accept={()=>{}} refresh={async()=>{}} loadShortcuts={()=>{}} shortcutError="" transportError=""/></div></MemoryRouter>);`;
const server=await createServer({root,server:{host:"127.0.0.1",port:0},logLevel:"error",plugins:[{name:"scene-demo",
  resolveId(id){if(id==="/__scenes.tsx")return id;},
  load(id){if(id==="/__scenes.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
    if(!req.url.startsWith("/__desktop"))return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));
  });}
}]});
let browser;
try{
  await server.listen();
  const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath:exe,headless:true});
  const p=await browser.newPage();
  p.setDefaultTimeout(14000);
  const errors=[];
  p.on("pageerror",e=>{console.error(e.message);errors.push(e.message);});
  await p.clock.setFixedTime(new Date("2026-12-20T15:28:00"));
  for(const scene of ["routine","focus","halo","daylight","night"]){
    await p.setViewportSize({width:1386,height:790});
    await p.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__desktop?"+scene,{waitUntil:"domcontentloaded",timeout:30000});
    await p.locator(".dwa-row").first().waitFor();
    await p.evaluate(()=>document.fonts.ready);
    await p.waitForTimeout(540);
    await p.screenshot({path:join(out,scene+".png"),animations:"disabled"});
    assert.equal(await p.locator(".dw-workbench").getAttribute("data-desktop-private-page"),"false");
    assert.equal(await p.locator(".dw-workbench > .dw-page-wall,.dw-scroll > .dw-page-wall").count(),0);
    const today=p.getByRole("button",{name:"今天 1",exact:true});
    assert.equal(await today.getAttribute("aria-pressed"),"true");
    assert.equal(await p.locator(".dwa-total").innerText(),"5 项待办");
    assert.equal(await p.locator(".dwa-row").count(),1);
    assert(!/待排|0 分钟/.test(await p.locator(".dwa-row").innerText()));
    if(scene==="focus")assert.equal(await p.locator(".dw-card").count(),1);
    if(scene!=="routine"&&scene!=="halo")continue;
    const day=p.getByRole("button",{name:"2026-12-23 · 1 项"});
    await day.focus();await p.keyboard.press("Enter");
    assert.equal(await p.locator(".dwa-row").count(),1);
    assert.match(await p.locator(".dwa-link").innerText(),/复习机器学习/);
    await p.getByRole("button",{name:"清除日期筛选"}).click();
    assert.equal(await p.locator(".dwa-row").count(),1);
    await p.getByRole("button",{name:"截止 5"}).click();
    assert.equal(await p.locator(".dwa-row").count(),5);
    await today.click();
    await p.getByRole("button",{name:"下个月"}).click();
    await p.getByText("2027 年 1 月").waitFor();
    await p.getByRole("button",{name:"回到本月"}).click();
    await day.waitFor();
    if(scene==="halo")continue;
    for(const [width,height] of [[1920,1080],[960,640],[800,600],[640,480],[390,844]]){
      await p.setViewportSize({width,height});
      await p.waitForTimeout(270);
      await p.screenshot({path:join(out,"small-"+width+".png"),animations:"disabled"});
      const info=await p.evaluate(()=>Array.from(document.querySelectorAll(".dw-card")).map(c=>[c.dataset.kind,c.clientWidth,c.clientHeight,c.scrollWidth,c.scrollHeight]));
      console.log(width,JSON.stringify(info));
      assert(!info.some(([,w,h,sw,sh])=>sw>w+2||sh>h+2));
    }
  }
  assert.deepEqual(errors,[]);
  console.log("PASS");
}finally{await browser?.close();await server.close()}
