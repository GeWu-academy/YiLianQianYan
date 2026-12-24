// Isolated WebView-like geometry. Only local synthetic shortcuts and fake native artwork.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {chromium} from "playwright-core";
import {createServer} from "vite";

const root=resolve(import.meta.dirname,"..");
const out=resolve(process.argv[2]??"../target/container-qa");
await mkdir(out,{recursive:true});
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script type="module" src="/__container.tsx"></script></html>';
const source=`
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {applyThemeToDom} from "/src/theme/applyTheme";
import {DEFAULT_THEME} from "/src/theme/presets";
import WorkbenchGridView from "/src/surfaces/desktop/WorkbenchGridView";
import {GridContents} from "/src/surfaces/desktop/WorkbenchLaunchGrid";
import {selectGridIcons,gridAt} from "/src/surfaces/desktop/workbenchGridDrop";
import {appearanceStyle,defaultAppearance} from "/src/surfaces/desktop/desktopAppearance";
import "/src/index.css";
import "/src/surfaces/desktop/desktopWorkbench.css";
import "/src/surfaces/desktop/desktopGlass.css";
import "/src/surfaces/desktop/workbenchCardSettings.css";
applyThemeToDom(DEFAULT_THEME,"light");
document.body.style.background="linear-gradient(135deg,#a0dad7,#ddedf9 45%,#b5bbfa)";
window.actions=[];
window.gridAt=gridAt;
window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
 if(command!=="desktop_shortcut_icon")throw new Error("unexpected command "+command);
 const canvas=document.createElement("canvas");
 canvas.width=canvas.height=64;
 const ctx=canvas.getContext("2d");
 ctx.fillStyle=["#237fc9","#6d68da","#cf5726","#c94869","#119677"][Number(args.id)%5]||"#5e67b5";
 ctx.beginPath();ctx.roundRect(0,0,64,64,15);ctx.fill();
 ctx.fillStyle="#fff";ctx.textAlign="center";ctx.font="bold 33px sans-serif";ctx.fillText(String.fromCharCode(64+Number(args.id)),32,44);
 return (await new Promise(done=>canvas.toBlob(done))).arrayBuffer();
}};
const titles=["编辑器","项目看板","浏览器","文件管理器","音乐","相机","便笺","邮箱","历史资料","同步工具","时钟","本地开发工作台和文档管理系统 2026 年度学习版"];
const entries=titles.map((title,i)=>({id:String(i+1),title,status:"快捷方式"}));
function App(){
 const [scope,profile]=useState("test"),[size,resize]=useState(5),[cell,pitch]=useState(58);
 const [edit,setEdit]=useState(false),[manage,dialog]=useState(false);
 const [items,itemsSet]=useState(entries);
 const [card,save]=useState({kind:"grid",id:"collection-1-demo",x:0,y:0,w:5,h:5,shortcuts:entries.map(t=>t.id)});
 const layout={version:4,pages:[{id:"test",name:"工作",groups:[],cards:[card]}]};
 const page=layout.pages[0];
 const snapshot={layout,revision:1,scope,catalog:{shortcuts:items,workspaces:[],conversations:[],approvals:[],covers:[]}};
 const settings=appearanceStyle(defaultAppearance);
 window.env={profile,setEdit,save,card,itemsSet,resize,pitch,page,entries};
 return <main className="dw-workbench" data-appearance="glass" data-material="frosted" data-editing={edit} data-motion="true"
   style={{...settings,padding:"12px",height:"100vh","--dw-cell":cell+"px","--dw-gap":"6px"}}>
   <WorkbenchGridView key={scope} page={page} groupId={null} snapshot={snapshot} columns={size} editing={edit}
     visible busy={false} onMove={next=>save(next.cards[0])} onBeginMove={(_,c,__,id)=>window.actions.push(["drag",id,c.resource_id])}
     onConfigure={(_,id)=>id?window.actions.push(["edit",id]):dialog(true)}
     onOpen={c=>window.actions.push(["open",c.resource_id])} onNotice={m=>window.actions.push(["notice",m])}/>
   {manage&&<GridContents card={card} snapshot={snapshot} error="" onReload={()=>{}} onClose={()=>dialog(false)} onSave={ids=>{save(selectGridIcons(card,ids));dialog(false);}}/>}
 </main>
}
createRoot(document.getElementById("root")).render(<App/>);`;
const server=await createServer({root,server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error",plugins:[{
  name:"application-container-fixture",
  resolveId(id){if(id==="/__container.tsx")return id;},
  load(id){if(id==="/__container.tsx")return source;},
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
    if(req.url!=="/__containers")return next();
    res.setHeader("Content-Type","text/html");res.end(await s.transformIndexHtml(req.url,html));
  });}
}]});
let browser;
try{
 await server.listen();
 const exe=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
 browser=await chromium.launch({executablePath:exe,headless:true});
 const p=await browser.newPage({viewport:{width:960,height:640}});
 const errors=[];
 p.on("pageerror",err=>{errors.push(err.message);console.error(err.message);});
 p.setDefaultTimeout(10000); p.setDefaultNavigationTimeout(50000);
 const btn=(name,root=p)=>root.getByRole("button",{name,exact:true});
 const shell=p.locator("[data-launch-grid]");
 const overlay=p.getByRole("dialog",{name:"应用容器"});
 const opener=btn("展开应用容器");
 const slotAt=locator=>locator.evaluate(el=>{
   const r=el.getBoundingClientRect();
   return window.gridAt({x:r.left+r.width/2,y:r.top+r.height/2},window.env.page.cards)?.slot;
 });
 const shot=async name=>p.screenshot({path:join(out,name+".png"),animations:"disabled"});
 const fit=async el=>assert(await el.evaluate(e=>e.clientWidth>=20&&e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1));
 const close=async()=>{await p.keyboard.press("Escape");await overlay.waitFor({state:"detached"});};
 const launched=id=>p.evaluate(id=>window.actions.some(row=>row[0]==="open"&&row[1]===id),id);
 await p.goto("http://127.0.0.1:"+server.httpServer.address().port+"/__containers");
 await shell.waitFor();
 await p.locator("img.dw-shortcut-icon").nth(11).waitFor();
 await fit(shell);await shot("grid");
 assert.equal(await slotAt(btn("打开编辑器")),0);
 await btn("打开编辑器").click();
 assert(await launched("1"));
 await opener.focus();await p.keyboard.press("Enter");
 await overlay.waitFor();
 await btn("列表",overlay).click();
 await btn("重命名容器",overlay).click();
 await overlay.getByLabel("容器名称").fill("我的工作台");
 await p.keyboard.press("Enter");await close();
 await p.locator(".dw-container-list").waitFor();
 await fit(shell);
 assert(await opener.evaluate(el=>el===document.activeElement));
 await shot("list");
 assert.equal(await slotAt(btn("打开项目看板")),1);
 assert.equal(await slotAt(opener),12);
 await p.reload();
 await opener.filter({hasText:"我的工作台"}).waitFor();
 await btn("打开项目看板").click();assert(await launched("2"));
 await btn("查看全部 12").click();
 const search=overlay.getByLabel("搜索容器中的应用");
 await search.fill("无匹配");await overlay.getByText("没有匹配的应用").waitFor();
 await p.keyboard.press("Escape");assert.equal(await search.inputValue(),"");
 await search.fill("2026");await p.keyboard.press("Enter");
 assert(await launched("12")); await overlay.waitFor({state:"detached"});
 await p.setViewportSize({width:390,height:590});
 await opener.click();await btn("图标",overlay).click();
 await shot("modal");
 await close();
 assert((await opener.boundingBox()).width<66);
 await opener.click();await btn("管理应用",overlay).click();
 const manager=p.getByRole("dialog",{name:"格子内容"});
 await manager.waitFor();
 await btn("仅看已选",manager).click();
 await manager.getByRole("checkbox").first().click();assert.equal(await manager.getByRole("checkbox").count(),11);
 await btn("取消",manager).click();
 assert.equal(await p.evaluate(()=>window.env.card.shortcuts.length),12);
 await p.reload();await opener.waitFor();
 await shot("icon");
 assert.equal(await slotAt(opener),12);
 assert((await opener.boundingBox()).width<66);
 await p.evaluate(()=>window.env.profile("other"));
 await p.locator(".dw-slot-grid").waitFor();
 assert((await opener.boundingBox()).width>100);
 assert.match(await opener.innerText(),/工作工具/);
 await p.evaluate(()=>window.env.profile("test"));await p.locator(".dw-container-icon").waitFor();
 await p.evaluate(()=>window.env.setEdit(true));
 await p.locator(".dw-slot-grid").waitFor();
 const first=p.locator('[data-slot-id="1"]');
 await first.focus();await p.keyboard.press("ArrowRight");
 await p.waitForFunction(()=>window.env.card.shortcut_slots?.["1"]===1);
 await p.evaluate(()=>window.env.setEdit(false));
 await opener.click();await btn("列表",overlay).click();await close();
 await p.locator(".dw-container-list").waitFor();
 assert.equal(await p.locator(".dw-container-row").first().getAttribute("data-slot-id"),"2");
 for(const n of [2,3,4,5]){
  await p.evaluate(n=>{window.env.save({...window.env.card,w:n,h:n,shortcuts:window.env.card.shortcuts.slice(0,n*n),shortcut_slots:{}});window.env.pitch(48);},n);
  await p.waitForTimeout(75);await fit(shell);
 }
 await p.evaluate(()=>{window.env.itemsSet([]);});
 await opener.click();await overlay.getByText(/部分应用不可用/).waitFor();
 assert(await overlay.locator(".dw-app-results button").first().isDisabled());
 await btn("网格",overlay).click();await close();
 await p.evaluate(()=>{window.env.save({...window.env.card,shortcuts:[]});window.env.itemsSet(window.env.entries);});
 await btn("向容器添加应用").click();await manager.waitFor();
 await manager.getByRole("checkbox").first().check();
 await btn("确定",manager).click();
 await p.locator('[data-slot-id="1"]').waitFor();
 assert.deepEqual(errors,[]);
 console.log("PASS grid, list, icon, launch, keyboard, overflow, modal, alias, reload, search, profile isolation, stale shortcut, empty state, editing");
}finally{await browser?.close();await server.close();}
