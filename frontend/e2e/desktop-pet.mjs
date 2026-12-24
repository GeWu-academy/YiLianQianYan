// Test the real pet windows and IndexedDB against an isolated synthetic IPC.
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {createServer} from "vite";
import {existsSync} from "node:fs";
import {join,resolve} from "node:path";
import {mkdir} from "node:fs/promises";
const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]??"../target/pet-qa");
await mkdir(out,{recursive:true});
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import DesktopPetSettings from "/src/surfaces/desktop/DesktopPetSettings";
import DesktopPet from "/src/surfaces/desktop/DesktopPet";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import "/src/index.css";
applyThemeToDom(DEFAULT_THEME,"light");
window.hits=[];window.peek=0;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"desktop-pet"},currentWebview:{label:"desktop-pet"}},transformCallback:()=>1,
 invoke:async(cmd,args)=>{
  if(cmd==="plugin:event|listen")return 1;
  if(cmd==="desktop_pet_companion_display")return {display_name:"小涟",avatar:null};
  if(cmd==="desktop_pet_regions")window.hits=args.runs;
  if(cmd==="desktop_pet_reminder"){window.peek++;return true;}
 }};
createRoot(document.getElementById("root")).render(location.search==="?pet"?<DesktopPet/>:<DesktopPetSettings/>);
`;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__pet.tsx"></script></html>';
const server=await createServer({root,logLevel:"error",server:{host:"127.0.0.1",port:5379,strictPort:false,hmr:false,watch:null},plugins:[{
  name:"pet",resolveId(id){if(id==="/__pet.tsx")return id;},load(id){if(id==="/__pet.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith("/__demo"))return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));});}
}]});
let browser;
try{
 await server.listen();
 const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
 browser=await chromium.launch({executablePath:exe,headless:true});
 const context=await browser.newContext();
 const settings=await context.newPage(),pet=await context.newPage();
 const errors=[];
 for(const page of [pet,settings]){
   page.setDefaultTimeout(10000);
   page.on("pageerror",e=>errors.push(e.message));
 }
 const btn=(page,name)=>page.getByRole("button",{name,exact:true});
 const base="http://127.0.0.1:"+server.httpServer.address().port+"/__demo";
 await settings.setViewportSize({width:690,height:790});
 await settings.goto(base);
 await pet.setViewportSize({width:156,height:246});
 await pet.goto(base+"?pet");
 await pet.locator(".pet-artwork[data-painted]").waitFor();
 const sample=await settings.evaluate(()=>{
   const c=document.createElement("canvas");c.width=130;c.height=240;
   const ctx=c.getContext("2d");const empty=c.toDataURL().split(",")[1];
   ctx.fillStyle="#7755ec";ctx.fillRect(15,20,100,200);ctx.clearRect(48,96,34,48);
   return [empty,c.toDataURL().split(",")[1]];
 });
 const input=settings.locator("input[aria-label=选择桌宠立绘]");
 const set=(index)=>input.setInputFiles({name:"art.png",mimeType:"image/png",buffer:Buffer.from(sample[index],"base64")});
 await set(0);
 await settings.getByRole("alert").filter({hasText:"全透明"}).waitFor();
 await set(1);
 await settings.getByText("已裁去透明留白并保存到本机。").waitFor();
 await pet.locator("img[src^=blob]").waitFor({state:"attached"});
 const hole=async(want)=>pet.waitForFunction(want=>{
   const el=document.querySelector(".pet-artwork");
   if(!el)return false;
   const box=el.getBoundingClientRect(),x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
   const hit=(x,y)=>window.hits.some(([row,a,b])=>row===y&&x>=a&&x<b);
   return hit(x,y)===want&&hit(x-33,y)&&!hit(1,1);
 },want);
 await hole(false);
 await settings.screenshot({path:join(out,"pet-settings.png")});
 await btn(settings,"半身").click();await hole(true);
 await btn(settings,"头像").click();await hole(true);
 await btn(settings,"全身").click();await hole(false);
 await pet.reload();await hole(false);
 await settings.getByRole("checkbox",{name:"全屏时允许桌宠探头提醒"}).check();
 await settings.waitForTimeout(135);
 await settings.evaluate(()=>{const channel=new BroadcastChannel("yilian-desktop-pet-chat");channel.postMessage({kind:"progress",ticket:"test",reminder:"10:00 待办提醒",fullscreenOnly:true});channel.close();});
 await btn(pet,"10:00 待办提醒，点击查看").waitFor();
 assert.equal(await pet.evaluate(()=>window.peek),1);
 for(const width of [690,540,390]){
   await settings.setViewportSize({width,height:760});await settings.waitForTimeout(130);
   assert(await settings.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"overflow "+width);
 }
 await btn(settings,"移除立绘").click();await btn(settings,"确认移除副本").click();
 await pet.locator('img[src*="xilian"]').waitFor({state:"attached"});
 if(process.argv[3]){
   await settings.setViewportSize({width:660,height:920});
   await input.setInputFiles(resolve(process.argv[3]));
   await settings.getByText("已裁去透明留白并保存到本机。").waitFor();
   await pet.locator("img[src^=blob]").waitFor({state:"attached"});
   for(const [name,pose] of [["头像","head"],["半身","half"],["全身","full"]]){
     await btn(settings,name).click();
     await pet.reload();
     await pet.locator("img[src^=blob]").waitFor({state:"attached"});
     await pet.waitForFunction(()=>window.hits.length>35);
     await pet.screenshot({path:join(out,"pet-"+pose+".png"),omitBackground:true});
   }
   await settings.screenshot({path:join(out,"pet-custom.png"),fullPage:true});
   console.log("PASS custom transparent artwork with three poses after reload");
 }
 assert.deepEqual(errors,[]);
 console.log("PASS transparent import, rejection, holes, head/half/full, reload, anonymous reminder, three widths and cleanup");
}finally{await browser?.close();await server.close();}
