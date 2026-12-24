// Browser UI fixture only. Persistence is covered in SQLite tests.
import {chromium} from "playwright-core";
import {createServer} from "vite";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {randomUUID} from "node:crypto";
process.env.VITE_CONTROL_SESSION_TOKEN=randomUUID();
process.env.VITE_API_BASE="http://127.0.0.1:18763";
const code=`
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import {initializeControlSession} from "/src/api/controlSession";
import Recent from "/src/features/memory/MemoryActivityView";
import Review from "/src/features/memory/MemoryCandidateReview";
import "/src/index.css";
import "/src/features/memory/memoryPageToolbar.css";
await initializeControlSession();
applyThemeToDom(DEFAULT_THEME,"light");
function Demo(){
 const [review,select]=useState(false);
 return <main style={{height:"100vh",display:"flex",flexDirection:"column",padding:12}}>
 {review?<Review onViewRelationship={()=>{}}/>:<Recent recent onReview={()=>select(true)} onPromoted={()=>{}} onPurged={()=>{}}/>}
 </main>
}
createRoot(document.querySelector("#root")).render(<MemoryRouter><Demo/></MemoryRouter>);`;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__recent.tsx"></script></html>';
const server=await createServer({root:resolve(import.meta.dirname,".."),logLevel:"error",server:{host:"127.0.0.1",port:18763,hmr:false,watch:null},plugins:[{
 name:"recent-memory",resolveId(id){if(id==="/__recent.tsx")return id;},load(id){if(id==="/__recent.tsx")return code;},
 configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith("/__recent-test"))return next();
 res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));});}
}]});
let browser;
try{
 await server.listen();
 browser=await chromium.launch({executablePath:process.env.YILIAN_UI_BROWSER||"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
 const p=await browser.newPage();
 const errors=[];p.on("pageerror",e=>errors.push(e.message));p.setDefaultTimeout(10000);
 let submissions,confirmed;
 await p.route(url=>url.pathname.startsWith("/api/"),async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  const send=(json,status=200)=>route.fulfill({json,status,headers:{"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"*"}});
  if(request.method()==="OPTIONS")return send({});
  const sources=[1,2].map(n=>({recorded_at:Date.now()-n*10000,conversation_id:"chat"+n,message_id:"m"+n}));
  if(path==="/api/memories/activity")return send({entries:[{kind:"chat_message",content:"我就读于青湖大学",recorded_at:Date.now(),id:"message:m1",revision_times:[]}],next_offset:null});
  if(path==="/api/memories/extract"){
   assert.deepEqual(request.postDataJSON(),{mode:"recent"});
   if(submissions++===0)return send({error:"当前档案已关闭提炼"},403);
   return send({candidate_ids:["suggestion"]});
  }
  if(path==="/api/memories/candidates")return send({entries:confirmed?[]:[{id:"suggestion",category:"fact",content:"我就读于青湖大学",created_at:Date.now(),source_kind:"user_message",source_conversation_id:"chat1",source_message_id:"m1",recent:{scope:"profile",sources}}],next_offset:null});
  if(path==="/api/memories/candidates/suggestion/accept"){
   const data=request.postDataJSON();assert.equal(data.scope,"profile");assert.equal(data.content,"我就读于青湖大学");confirmed=true;return send({id:"saved",...data});
  }
  return send({},404);
 });
 for(const [width,height] of [[1386,790],[640,480],[390,844]]){
  submissions=0;confirmed=false;await p.setViewportSize({width,height});
  await p.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__recent-test");
  if(errors.length)throw new Error(errors.join(", "));console.log("width",width);
  const click=name=>p.getByRole("button",{name,exact:true}).click();
  await click("提炼长期记忆");await p.getByText("当前档案已关闭提炼").waitFor();
  await click("提炼长期记忆");await click("查看待审阅");
  await p.getByText(/近期提炼 · 2 条依据/).click();
  assert.equal(await p.locator(".memory-evidence a").count(),2);
  assert.equal(await p.locator(".memory-evidence a").nth(1).getAttribute("href"),"/chat/chat2?message=m2");
  assert.equal(confirmed,false);
  assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth&&[...document.querySelectorAll(".memory-layer-scroll,.memory-activity-detail")].every(el=>el.scrollWidth<=el.clientWidth+1)));
  await click("确认并保存");await p.getByText("已保存为长期记忆").waitFor();
  assert.equal(confirmed,true);
 }
 assert.deepEqual(errors,[]);console.log("PASS recent memory extraction, disabled and retry, evidence, approval, 1386/640/390 widths (mock HTTP)");
} finally {await browser?.close();await server.close();}
