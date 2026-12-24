// UI-only search settings regression. All API calls are handled in this test.
import {createServer} from "vite";
import {chromium} from "playwright-core";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {existsSync} from "node:fs";

const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__settings.tsx"></script></html>';
const source=`
import React from "react";
import {createRoot} from "react-dom/client";
import {SearchPanel} from "/src/features/settings/sections/BasicConfiguration";
import {initializeControlSession} from "/src/api/controlSession";
import "/src/index.css";
window.__TAURI_INTERNALS__={invoke:async command=>{
  if(command==="get_control_session_token")return crypto.randomUUID();
  throw new Error("Unsupported test operation");
}};
await initializeControlSession();
createRoot(document.getElementById("root")).render(<SearchPanel/>);`;
const server=await createServer({root:resolve(import.meta.dirname,".."),logLevel:"error",server:{host:"127.0.0.1",port:0},plugins:[{
  name:"search-settings-fixture",
  resolveId(id){if(id==="/__settings.tsx")return id;},
  load(id){if(id==="/__settings.tsx")return source;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
    if(req.url!=="/__settings")return next();
    res.setHeader("Content-Type","text/html");
    res.end(await s.transformIndexHtml(req.url,html));
  });}
}]});
let browser;
try{
  await server.listen();
  const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath,headless:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(16000);
  page.on("pageerror",e=>console.error(e.message));
  const providers=["brave","tavily"].map(provider=>({provider,provider_account_id:null,base_url:provider==="brave"?"https://api.search.brave.com":"https://api.tavily.com",configured:true,official:true}));
  let config={...providers[0],providers,auto_switch:true};
  const saved=[];
  await page.route("**/api/**",async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;
    if(!path.startsWith("/api/"))return route.continue();
    const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*","Access-Control-Allow-Methods":"GET, POST, PUT, OPTIONS"};
    if(request.method()==="OPTIONS")return route.fulfill({headers,status:204});
    if(path==="/api/search/config"){
      if(request.method()==="PUT"){
        const data=request.postDataJSON();
        assert(!data.api_key);
        saved.push(data.auto_switch);
        config={...config,...providers.find(p=>p.provider===data.provider),auto_switch:data.auto_switch};
      }
      return route.fulfill({headers,json:config});
    }
    if(path==="/api/provider-accounts")return route.fulfill({headers,json:[]});
    if(path==="/api/search")return route.fulfill({headers,json:{provider:"tavily",attempts:["brave","tavily"],results:[{title:"本地测试结果",url:"https://example.invalid/"}]}});
    await route.abort();
  });
  await page.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__settings");
  const toggle=page.getByRole("checkbox",{name:"搜索失败时自动切换"});
  await toggle.waitFor();
  assert(await toggle.isChecked());
  await page.getByText("Brave Search → Tavily",{exact:true}).waitFor();
  for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]){
    await page.setViewportSize({width,height});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  await toggle.focus();await page.keyboard.press("Space");
  await page.getByRole("button",{name:"保存搜索配置"}).click();
  await page.getByText("搜索配置已保存").waitFor();
  await page.reload();
  assert(!await toggle.isChecked());
  await toggle.check();
  await page.getByRole("button",{name:"保存搜索配置"}).click();
  await page.getByText("搜索配置已保存").waitFor();
  assert.deepEqual(saved,[false,true]);
  await page.getByText("测试搜索",{exact:true}).click();
  await page.getByRole("button",{name:"发送真实搜索请求"}).click();
  await page.getByText("已自动切换 · Brave Search → Tavily").waitFor();
  await page.getByText("本地测试结果").waitFor();
  console.log("PASS settings order, 5 widths, keyboard toggle, reload, restore, fallback attribution (fixture)");
} finally {
  await browser?.close();
  await server.close();
}
