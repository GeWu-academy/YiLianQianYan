// Synthetic model inventory, real React controls and keyboard handling. No user profile or provider calls.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] || "../target/composer-model-controls");
await mkdir(out, {recursive:true});
process.chdir(root);
const fixture = `
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {ComposerModelControls} from "/src/components/chat/ComposerModelControls";
import {adaptiveDepth} from "/src/components/chat/chatRequestOptions";
import {DEFAULT_THEME} from "/src/theme/presets";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {initializeControlSession} from "/src/api/controlSession";
import "/src/index.css";
import "/src/components/chat/compactComposer.css";
await initializeControlSession();
window.theme=(fontSize,scheme)=>applyThemeToDom({...DEFAULT_THEME,fontSize},scheme);
window.theme(17,"light");
const cli = [{id:"cli:codex",label:"Codex CLI",ready:true},{id:"cli:app",label:"Codex App Server",ready:false},{id:"cli:gemini",label:"Gemini CLI",ready:false}];
const model = {id:"one",label:"DeepSeek",model:"deepseek-flash",provider:"deepseek",api_format:"openai"};
const extra = Array.from({length:10},(_,i)=>({...model,id:"extra-"+i,label:"实验室模型 "+i,model:"notes-"+i+"-v1"}));
extra[9].label="小组自定义模型名称比较长".repeat(5);
let failed=location.search==="?retry";
window.fetch=async url=>{
  const path=new URL(String(url),location.href).pathname;
  const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json"}});
  if(path==="/api/chat/readiness")return reply({configured:true,available:true,model:"DeepSeek",provider:"deepseek",thinking_modes:["standard","thinking"]});
  if(path==="/api/agents")return reply({agents:[{name:"知澜 · 研究分析",enabled:true,id:"research"}]});
  if(path==="/api/chat/cli-providers")return reply(cli);
  if(path==="/api/llm/models"){
    if(failed){failed=false;return reply({error:"test"},500);}
    return reply(location.search==="?many"?[model,...extra]:[model]);
  }
  throw Error(path);
};
function Fixture(){
  const [chosen,setChosen]=useState("");
  const [role,setRole]=useState("");
  const [auto,setAuto]=useState(true);
  const [thinking,setThinking]=useState("standard");
  const [message,setMessage]=useState("");
  const [levels,setLevels]=useState(["standard"]);
  window.setMessage=setMessage;
  return <div style={{position:"fixed",bottom:22,left:"45%"}}>
    <ComposerModelControls automatic={auto} setAutomatic={setAuto} modelId={chosen} onModel={setChosen}
      agentId={role} onAgent={setRole} thinking={adaptiveDepth(message,levels,thinking,auto)} onThinking={setThinking} setSupported={setLevels} disabled={false}/>
  </div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;
const server=await createServer({
  root,configFile:false,mode:"test",logLevel:"error",server:{host:"127.0.0.1",port:5191,hmr:false,watch:null},
  define:{"import.meta.env.VITE_CONTROL_SESSION_TOKEN": JSON.stringify(crypto.randomUUID())},
  plugins:[{
    name:"model-control-fixture",resolveId:id=>id==="/__model.tsx"?id:null,load:id=>id==="/__model.tsx"?fixture:null,
    configureServer(dev){dev.middlewares.use(async(req,res,next)=>{
      if(!req.url.startsWith("/__panel"))return next();
      res.setHeader("Content-Type","text/html");
      res.end(await dev.transformIndexHtml(req.url,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__model.tsx"></script></html>'));
    });}
  }]
});
let browser;
try{
  await server.listen();
  const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
  browser=await chromium.launch({executablePath,headless:true});
  const page=await browser.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  const base="http://127.0.0.1:"+server.httpServer.address().port;
  await page.route("**/*",r=>r.request().url().startsWith(base+"/")?r.continue():r.abort());
  const trigger=page.getByRole("button",{name:"模型与思考设置"});
  const panel=page.getByRole("dialog",{name:"模型与思考设置"});
  const radio=name=>panel.getByRole("radio",{name,exact:true});
  const model=panel.getByRole("button",{name:/DeepSeek deepseek-flash/});
  const open=async(suffix="")=>{
    await page.goto(base+"/__panel"+suffix);
    await trigger.click({timeout:25000});
    await panel.getByText("Codex CLI",{exact:true}).waitFor();
  };
  const capture=async name=>panel.screenshot({path:join(out,name+".png"),animations:"disabled"});
  await open();
  await capture("initial");
  await page.evaluate(()=>window.setMessage("机器学习有哪些回归，详细的讲解下呢"));
  await panel.getByText(/本轮.*深度/).waitFor();
  assert(await radio("自动").isChecked());
  await capture("detail");
  await page.evaluate(()=>window.setMessage("前面太长了，压缩成一句话"));
  await panel.getByText(/本轮.*标准/).waitFor();
  assert.equal(await panel.getByText("Gemini CLI").isVisible(),false);
  assert.equal(await radio("自动").isChecked(),true);
  const geometry=[];
  for(const [width,height,fontSize,scheme] of [[1386,790,17,"light"],[960,640,17,"light"],[800,600,17,"dark"],[640,480,17,"light"],[390,844,17,"light"],[390,600,22,"light"]]){
    await page.setViewportSize({width,height});
    await page.evaluate(([font,mode])=>window.theme(font,mode),[fontSize,scheme]);
    await page.waitForTimeout(110);
    const g=await panel.evaluate(el=>{
      const b=el.getBoundingClientRect();
      const overflow=[el,...el.querySelectorAll("button,label,.composer-model-list")].some(n=>n.scrollWidth>n.clientWidth+2);
      return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,overflow,
        scrollable:[el,...el.querySelectorAll("*")].filter(n=>/(auto|scroll)/.test(getComputedStyle(n).overflowY)&&n.scrollHeight>n.clientHeight+1).length};
    });
    geometry.push({width,height,fontSize,scheme,...g});
    await capture("panel-"+width+"-"+fontSize);
    assert(!g.overflow&&g.left>=0&&g.right<=width&&g.top>=0&&g.bottom<=height&&g.scrollable<=1,JSON.stringify(g));
  }
  await page.setViewportSize({width:1386,height:790});
  await page.evaluate(()=>window.theme(17,"light"));
  await panel.getByRole("button",{name:/未就绪/}).click();
  await panel.getByText("Gemini CLI").waitFor();
  await panel.getByRole("button",{name:/未就绪/}).click();
  await model.click();
  assert.equal(await model.getAttribute("aria-pressed"),"true");
  await panel.getByRole("combobox",{name:"智能体"}).selectOption("research");
  await radio("自动").focus();
  await page.keyboard.press("ArrowRight");
  assert(await radio("标准").isChecked());
  await radio("深度").click();
  assert(await radio("深度").isChecked());
  await page.evaluate(()=>window.setMessage("简单说"));
  assert(await radio("深度").isChecked());
  await capture("manual");
  await page.keyboard.press("Tab");
  assert(await panel.evaluate(el=>el.contains(document.activeElement)));
  await panel.getByRole("button",{name:/Codex CLI/}).click();
  assert.equal(await panel.getByRole("radio").count(),0);
  assert.equal(await panel.getByRole("combobox",{name:"智能体"}).count(),0);
  await page.keyboard.press("Escape");
  assert(await trigger.evaluate(el=>document.activeElement===el));
  await open("?many");
  const search=panel.getByRole("searchbox");
  await search.fill("codex");
  assert.equal(await panel.getByText("没有匹配的模型").count(),0);
  await search.fill("gemini");
  await panel.getByText("Gemini CLI").waitFor();
  await panel.getByRole("button",{name:/未就绪/}).click();
  assert.equal(await panel.getByText("Gemini CLI").isVisible(),false);
  await search.fill("未命中");
  await panel.getByText("没有匹配的模型").waitFor();
  await search.fill("notes-9");
  await panel.getByRole("button",{name:/小组自定义/}).click();
  await page.keyboard.press("Escape");
  await trigger.click();
  assert.equal(await search.inputValue(),"");
  const current=panel.getByRole("button",{name:/小组自定义/});
  await current.waitFor();
  assert(await current.evaluate(el=>{
    const box=el.getBoundingClientRect(),parent=el.parentElement.getBoundingClientRect();
    return box.top>=parent.top-1&&box.bottom<=parent.bottom+1;
  }));
  await open("?retry");
  await panel.getByRole("button",{name:"重试"}).click();
  await model.waitFor();
  assert.deepEqual(errors,[]);
  await writeFile(join(out,"summary.json"),JSON.stringify({geometry,errors,scope:"Isolated synthetic model inventory; real selection, keyboard, search and retry."},null,2));
  console.log("PASS model controls, search, CLI, keyboard, retry and six layouts");
}finally{
  await browser?.close();
  await server.close();
}
