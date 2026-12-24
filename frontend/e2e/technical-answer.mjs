// Actual answer renderer with a synthetic technical response, no account or API.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {createServer} from "vite";
import {chromium} from "playwright-core";
const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]||"../target/math-preview");
await mkdir(out,{recursive:true});
process.chdir(root);
const lesson=String.raw`矩阵运算讲义
一、基本概念
**矩阵**：由 $m$ 行 $n$ 列排成的矩形数表，记作 $A_{m\times n}$，元素写作 \(a_{ij}\)。
**同型矩阵**：行数和列数都相同的两个矩阵。
二、加法与数乘
**矩阵加法**：只有当 A、B 同型时才能相加，对应位置的元素相加。
$$(A+B)_{ij}=a_{ij}+b_{ij}$$
数乘：给定一个数 $k$，矩阵中的每个元素都乘以 $k$。
$$(kA)_{ij}=k\cdot a_{ij}$$
性质：A+B=B+A，A+O=A，A+(-A)=O。
三、矩阵乘法（核心）
设 A 是 $m\times n$ 矩阵，B 是 $n\times p$ 矩阵，则 AB 是 $m\times p$ 矩阵。
$$C_{ij}=\sum_{k=1}^{n}a_{ik}b_{kj}$$
即 **A 的第 i 行** 与 **B 的第 j 列** 对应元素相乘再求和。
**关键性质**：
- 一般不满足交换律，$AB\ne BA$
- 满足结合律，$(AB)C=A(BC)$
- 满足分配律，$A(B+C)=AB+AC$
四、例题
\[
\begin{bmatrix}1&2\\3&4\end{bmatrix}
\begin{bmatrix}2&0\\1&1\end{bmatrix}
=\begin{bmatrix}4&2\\10&4\end{bmatrix}
\]`;
const jsx=`
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import ConversationMarkdown from "/src/components/chat/ConversationMarkdown";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import "/src/index.css";
const root=createRoot(document.querySelector("#root"));
window.show=(text,streaming=false)=>root.render(<MemoryRouter><ConversationMarkdown text={text} streaming={streaming} revealFrom={streaming?Math.max(0,text.length-3):undefined}/></MemoryRouter>);
window.setTheme=(fontSize,scheme)=>applyThemeToDom({...DEFAULT_THEME,fontSize},scheme);
window.setTheme(17,"light");`;
const html='<!doctype html><html lang="zh-CN"><meta charset=utf-8><style>html,body,main#root{height:auto!important;overflow:visible!important}body{background:var(--surface-solid)}main#root{max-width:810px;margin:auto;padding:18px;box-sizing:border-box}</style><main id="root"></main><script type=module src="/__lesson.tsx"></script></html>';
const server=await createServer({root,configFile:false,mode:"test",logLevel:"error",server:{host:"127.0.0.1",port:5371,hmr:false,watch:null},plugins:[{
 name:"math-fixture",resolveId(id){if(id==="/__lesson.tsx")return id;},load(id){if(id==="/__lesson.tsx")return jsx;},
 configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!=="/__math")return next();res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));});}
}]});
let browser;
try{
 await server.listen();
 const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
 browser=await chromium.launch({executablePath,headless:true});
 const p=await browser.newPage({viewport:{width:820,height:960}});
 const errors=[];
 p.on("pageerror",e=>errors.push(e.message));
 await p.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async s=>{window.copied=s;}}}));
 await p.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__math");
 await p.waitForFunction(()=>!!window.show);
 const geometry=[];
 for(const [width,font,scheme] of [[820,17,"light"],[620,17,"dark"],[390,22,"light"]]){
  await p.setViewportSize({width,height:960});
  await p.evaluate(([text,font,scheme])=>{window.setTheme(font,scheme);window.show(text)},[lesson,font,scheme]);
  await p.locator(".katex-display").nth(3).waitFor({timeout:14000});
  await p.evaluate(()=>document.fonts.ready);
  await p.waitForTimeout(420);
  assert.equal(await p.locator("h1").count(),1);
  assert.equal(await p.locator("h2").count(),4);
  assert.equal(await p.locator(".katex-display").count(),4);
  assert.equal(await p.locator(".lesson-tex-raw,em").count(),0);
  assert.equal(await p.locator("li").count(),3);
  assert(await p.locator(".katex .mtable").count()>=3);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  geometry.push({width,font,scheme,display:4,inline:await p.locator(".lesson-tex-inline").count()});
  await p.screenshot({path:join(out,"matrix-"+width+".png"),fullPage:true});
 }
 await p.getByRole("button",{name:"复制公式源码"}).nth(2).click();
 assert.equal(await p.evaluate(()=>window.copied),"C_{ij}=\\sum_{k=1}^{n}a_{ik}b_{kj}");
 await p.evaluate(text=>window.show(text,true),lesson.slice(0,lesson.indexOf("$$C_{ij}")+12));
 await p.waitForTimeout(125);
 await p.evaluate(text=>window.show(text,true),lesson);
 await p.locator(".katex-display").nth(3).waitFor();
 assert.deepEqual(errors,[]);
 await writeFile(join(out,"report.json"),JSON.stringify({geometry,errors,streaming:true,copied:true},null,2));
 console.log("PASS technical answers, math, matrix, copy, streaming, wide/compact, light/dark");
}finally{await browser?.close();await server.close();}
