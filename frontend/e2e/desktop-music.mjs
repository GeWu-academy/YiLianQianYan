// Self-contained audio exercise. No microphone, file picker, personal files or system output.
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {createServer} from "vite";
import {existsSync} from "node:fs";
import {mkdir} from "node:fs/promises";
import {join,resolve} from "node:path";

const out=resolve(process.argv[2]??"../target/music-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__music.tsx"></script></html>';
const code=`
import React from "react";
import {createRoot} from "react-dom/client";
import MusicVisualizer from "/src/surfaces/desktop/MusicVisualizer";
import {clearMusicPage} from "/src/surfaces/desktop/musicLibrary";
import "/src/index.css";
const root=createRoot(document.querySelector("#root"));
window.clearPage=clearMusicPage;
window.show=(pageId="a",visible=true,scope="fixture",motion=true,lowMemory=false)=>{
  root.render(<React.StrictMode><main className="dw-workbench" style={{padding:"12px",background:"#082044"}}>
    <div className="dw-motion-wall"/>
    <div id="card" style={{width:"calc(100vw - 24px)",height:"calc(100dvh - 24px)",borderRadius:"22px",overflow:"hidden",border:"1px solid #abd4ff66"}}>
      <MusicVisualizer scope={scope} pageId={pageId} visible={visible} motion={motion} lowMemory={lowMemory}/>
    </div>
  </main></React.StrictMode>);
};
window.show();`;
const server=await createServer({root:resolve(import.meta.dirname,".."),logLevel:"error",server:{host:"127.0.0.1",port:0,strictPort:false},plugins:[{
  name:"desktop-music-test",
  resolveId(id){if(id==="/__music.tsx")return id;},
  load(id){if(id==="/__music.tsx")return code;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
    if(req.url!=="/__music")return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));
  });}
}]});

import {wave} from "./fixture-audio.mjs";
let browser;
try {
  await server.listen();
  const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(v=>v&&existsSync(v));
  browser=await chromium.launch({executablePath:exe,headless:true,args:["--mute-audio","--disable-audio-output"]});
  const page=await browser.newPage({viewport:{width:594,height:368}});
  const errors=[],outbound=[];
  page.on("pageerror",e=>{errors.push(e.message);console.log(e.message);});
  page.on("request",r=>{if(!/^(http:\/\/127\.0\.0\.1:|blob:|data:)/.test(r.url()))outbound.push(r.resourceType());});
  await page.addInitScript(()=>{
    window.AudioContext=class extends AudioContext{
      constructor(){super({sinkId:{type:"none"}});}
    };
    window.microphoneUsed=false;
    navigator.mediaDevices.getUserMedia=async()=>{window.microphoneUsed=true;throw new Error("No capture permitted");};
  });
  page.setDefaultTimeout(11000);
  const button=name=>page.getByRole("button",{name,exact:true});
  const upload=page.locator('input[type=file][aria-label="选择本地音乐文件"]');
  const ready=()=>page.locator(".mv-pick:enabled").waitFor();
  const screen=name=>page.screenshot({path:join(out,name+".png"),animations:"disabled"});
  const energy=()=>page.locator(".dw-motion-wall").evaluate(e=>e.style.getPropertyValue("--music-energy"));
  const status=text=>page.locator(".mv-copy [role=status]").filter({hasText:text}).waitFor();
  const silent=wave("静音样本.wav",true);
  const tone=wave("海岸余光 · 合成频谱测试.wav");
  const bad={name:"损坏样本.wav",mimeType:"audio/wav",buffer:Buffer.from("invalid audio")};
  const ignored={name:"不是音频.txt",mimeType:"text/plain",buffer:Buffer.from("example")};
  await page.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__music");
  await ready();
  await screen("empty");
  await upload.setInputFiles([]);
  await ready();
  await page.evaluate(()=>{document.querySelector("input[type=file]").showPicker=()=>{throw new DOMException("denied");};});
  await button("添加本地音乐").click();
  await page.getByText("未能打开文件选择器，请稍后重试").click();
  await ready();
  await upload.setInputFiles([tone,silent,bad,ignored]);
  await status("1 / 3");
  await page.getByRole("alert").filter({hasText:"跳过 1 个"}).click();
  assert(await page.locator("audio").evaluate(el=>el.paused));
  await button("静音").click();
  await button("播放音乐").click();
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>.2);
  await page.waitForFunction(()=>Number(document.querySelector(".dw-motion-wall").style.getPropertyValue("--music-energy"))>.1);
  const pixels=()=>page.locator("canvas").evaluate(c=>{
    const ctx=c.getContext("2d"),buffer=ctx.getImageData(0,0,c.width,c.height).data;
    let ink=0;
    for(let i=3;i<buffer.length;i+=4)if(buffer[i]>10)ink++;
    return ink;
  });
  assert(await pixels()>1500);
  await screen("spectrum");
  await button("显示波形").click();
  await page.waitForFunction(()=>document.querySelector("canvas").width>100);
  await page.waitForTimeout(120);
  assert(await pixels()>1500);
  await screen("wave");
  await page.evaluate(()=>window.show("a",false));
  await page.waitForFunction(()=>!document.querySelector(".dw-motion-wall").style.getPropertyValue("--music-energy"));
  await page.evaluate(()=>window.show("a",true));
  await page.waitForFunction(()=>Number(document.querySelector(".dw-motion-wall").style.getPropertyValue("--music-energy"))>.1);
  await page.evaluate(()=>window.show("a",true,"fixture",true,true));
  await page.waitForFunction(()=>!document.querySelector(".dw-motion-wall").style.getPropertyValue("--music-energy"));
  await page.evaluate(()=>window.show());
  await button("暂停音乐").click();
  await button("播放音乐").waitFor();
  assert.equal(await energy(),"");
  await page.getByRole("slider",{name:"播放进度"}).focus();
  await page.keyboard.press("End");await page.keyboard.press("Home");
  for(let i=0;i<14;i++)await page.keyboard.press("ArrowRight");
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>1);
  await page.reload();
  await status("已暂停");
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>1);
  assert(await page.locator("audio").evaluate(el=>el.paused));
  await button("取消静音").waitFor();
  await button("显示频谱").waitFor();
  await button("下一首").click();
  await status("2 / 3");
  await button("播放音乐").click();
  await status("当前片段无声");
  assert.equal(Number(await energy()),0);
  await button("下一首").click();
  await status("无法读取音频");
  await button("播放列表").click();
  await screen("playlist");
  await button("移除 损坏样本.wav").click();
  await status("2 / 2");
  await button("播放 海岸余光 · 合成频谱测试.wav").click();
  await button("暂停音乐").waitFor();
  await upload.setInputFiles([]);
  await status("1 / 2");
  await page.evaluate(()=>document.querySelector("audio").currentTime=14.9);
  await status("2 / 2");
  await button("暂停音乐").waitFor();
  await button("播放模式 · 顺序播放").click();
  await button("播放模式 · 列表循环").click();
  await page.evaluate(()=>document.querySelector("audio").currentTime=14.9);
  await page.waitForFunction(()=>{const a=document.querySelector("audio");return !a.paused&&a.currentTime>.1&&a.currentTime<1;});
  await status("2 / 2");
  await button("播放模式 · 单曲循环").click();
  await page.evaluate(()=>document.querySelector("audio").currentTime=14.9);
  await status("等待播放");
  assert(await page.locator("audio").evaluate(el=>el.paused));
  await button("播放列表").click();
  await button("播放 海岸余光 · 合成频谱测试.wav").focus();
  await page.keyboard.press("Escape");
  assert.equal(await button("播放列表").getAttribute("aria-pressed"),"false");
  assert(await button("播放列表").evaluate(b=>b===document.activeElement));
  for(const [width,height] of [[700,440],[560,320],[330,280],[286,225],[240,175]]){
    await page.setViewportSize({width:width+24,height:height+24});
    const failed=await page.locator(".mv-player").evaluate(root=>{
      const box=root.getBoundingClientRect();
      return Array.from(root.querySelectorAll("button,input,.mv-body")).filter(el=>{
        const r=el.getBoundingClientRect();
        return r.width && (r.x<box.x-1||r.y<box.y-1||r.right>box.right+1||r.bottom>box.bottom+1);
      }).map(el=>el.outerHTML.slice(0,100));
    });
    assert.deepEqual(failed,[],"outside "+width+"px "+JSON.stringify(failed));
    if(width===330)await screen("small");
  }
  await page.evaluate(()=>window.show("b"));
  await ready();
  await page.evaluate(()=>window.show("a",true,"another-profile"));
  await ready();
  await page.evaluate(()=>window.show());
  await status("2 / 2");
  await page.emulateMedia({reducedMotion:"reduce"});
  await button("上一首").click();
  await button("播放音乐").click();
  await button("暂停音乐").waitFor();
  await page.waitForTimeout(360);
  assert.equal(await energy(),"");
  await button("暂停音乐").click();
  await button("下一首").click();
  assert.equal(await page.evaluate(()=>window.microphoneUsed),false);
  await page.evaluate(()=>window.show("b"));
  await ready();
  await page.evaluate(()=>window.clearPage("fixture","a"));
  await page.reload();
  await ready();
  await page.setViewportSize({width:594,height:368});
  await page.evaluate(()=>{
    Object.defineProperty(window,"indexedDB",{value:undefined});
    Object.defineProperty(window,"AudioContext",{value:undefined});
  });
  await upload.setInputFiles([tone]);
  await page.getByRole("alert").filter({hasText:"保存失败"}).waitFor();
  await button("静音").click();
  await button("播放音乐").click();
  await status("设备暂不支持可视化");
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>.2);
  await button("暂停音乐").click();
  await page.reload();
  await ready();
  assert.deepEqual(outbound,[]);
  assert.deepEqual(errors,[]);
  console.log("PASS local files, denied picker, empty selection, partial rejection, true bars/waves, playback, hidden, low memory, silent, seek, reload, next, broken audio, queue removal, auto advance, Esc, 5 sizes, scope/page isolation, end-of-queue, repeat one, reduced motion, cleanup, IndexedDB and audio analysis unavailable.");
}finally{await browser?.close();await server.close();}
