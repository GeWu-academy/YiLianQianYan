import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

const button=(page,name)=>page.getByRole("button",{name,exact:true});

async function layout(page, label) {
 return page.evaluate(async label=>{
  await document.fonts.ready;
  await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  const surfaces=[document.documentElement,...document.querySelectorAll('.software-page,.software-main,[role="dialog"]')];
  const bounds=surfaces.filter(element=>element.clientWidth>0).map(element=>({
   name:element.getAttribute("role") || element.className || element.tagName,
   client:element.clientWidth, scroll:element.scrollWidth,
  }));
  return {label,width:innerWidth,height:innerHeight,bounds};
 },label);
}

export async function openRegistration({main,shot,check,evidence}) {
 assert.equal(new URL(main.url()).pathname,"/software");
 await main.getByRole("heading",{name:"软件挂载",exact:true}).waitFor();
 const register=button(main,"登记软件").last();
 await register.waitFor();
 const dialog=main.getByRole("dialog",{name:"登记软件",exact:true});
 const metrics=[];
 const cdp=await main.context().newCDPSession(main);
 try {
  // Stress only WebView2's CSS viewport. Clear emulation before measuring HWNDs.
  const scale=await main.evaluate(()=>devicePixelRatio);
  for(const width of [1366,960,390]) {
   await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:768,deviceScaleFactor:scale,mobile:false});
   await register.waitFor();
   const empty=await layout(main,"empty");
   assert.equal(empty.width,width);
   metrics.push(empty);
   await shot("catalog-empty-"+width+".png");
   await register.focus();
   await main.keyboard.press("Enter");
   await dialog.waitFor();
   metrics.push(await layout(main,"registration"));
   await shot("catalog-registration-"+width+".png");
   await main.keyboard.press("Escape");
   await dialog.waitFor({state:"hidden"});
  }
 } finally {
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await cdp.detach();
  await writeFile(join(evidence,"catalog-layout.json"),JSON.stringify(metrics,null,2));
 }
 for (const row of metrics) for(const surface of row.bounds)
  assert.ok(surface.scroll<=surface.client+2,JSON.stringify({row,surface}));
 check("the empty catalog and registration fit 1366, 960 and 390 CSS pixels in WebView2 and support Enter / Escape");
 await register.click();
}

export async function checkSingleRegistration({main,shot,check,registration}) {
 assert.equal(registration.allow_actions,false);
 assert.equal(registration.allow_observe,false);
 await button(main,"连接软件").waitFor();
 const toggle=button(main,"软件列表");
 assert.equal(await toggle.getAttribute("aria-expanded"),"false");
 await shot("catalog-selected.png");
 await main.keyboard.press("Control+f");
 await main.locator(".sw-search input:focus").waitFor();
 assert.equal(await toggle.getAttribute("aria-expanded"),"true");
 await shot("catalog-list.png");
 await toggle.click();
 assert.equal(await toggle.getAttribute("aria-expanded"),"false");
 check("a single saved registration keeps the list collapsed by default and both AI grants off");
}

async function stageMetrics(main, native) {
 const result=await main.evaluate(()=>{
  const node=document.querySelector('[aria-label="软件原生显示区域"]');
  const area=node.getBoundingClientRect();
  const root=document.querySelector(".software-page").getBoundingClientRect();
  const overlaps=[...document.querySelectorAll('.software-page button,.software-page select')]
   .filter(el=>!node.contains(el)).filter(el=>{
    const r=el.getBoundingClientRect();
    return Math.min(area.bottom,r.bottom)>Math.max(area.top,r.top)+1
     && Math.min(area.right,r.right)>Math.max(area.left,r.left)+1;
   }).map(el=>el.getAttribute("aria-label")||el.textContent.trim());
  return {viewport:[innerWidth,innerHeight],host:[root.width,root.height],pane:[area.width,area.height],
   ratio:area.width*area.height/(root.width*root.height),overlaps,
   focused:document.activeElement?.getAttribute("aria-label")||document.activeElement?.textContent?.trim().slice(0,40)};
 });
 assert.deepEqual(result.overlaps,[],"an active native HWND must not cover the software page controls");
 assert.ok(native.button_hit && native.above_host && !native.host_covers_button);
 assert.ok(!native.host_topmost && !native.target_topmost);
 return {...result,native};
}

export async function checkFocusAndRelease({main,until,check,shot,mode,release,snapshot,evidence,placements,dockedPlacement,nativePlacement,targetA,captureTarget,targetBinary}) {
 const states={normal:await stageMetrics(main,await dockedPlacement(targetA))};
 async function toggle(from,to,label) {
  const action=button(main,from);
  await until(()=>action.isEnabled(),Boolean,from+" is available");
  await action.focus();
  await main.keyboard.press("Enter");
  await button(main,to).waitFor();
  const next=await stageMetrics(main,await dockedPlacement(targetA));
  assert.equal(next.native.target_foreground,states.normal.native.target_foreground,"layout must not activate the external window");
  assert.equal(next.native.host_foreground,states.normal.native.host_foreground,"layout must not activate the workspace");
  await shot("catalog-"+label+".png");
  return next;
 }
 states.focus=await toggle("专注窗口","退出专注","focused");
 await captureTarget("focused-win32.png");
 assert.equal(states.focus.focused,"退出专注");
 states.normalAgain=await toggle("退出专注","专注窗口","normal");
 assert.equal(states.normalAgain.focused,"专注窗口");
 await writeFile(join(evidence,"catalog-focus.json"),JSON.stringify(states,null,2));
 assert.ok(states.focus.ratio>states.normal.ratio,"focus mode should give the live software window more space");
 assert.deepEqual(states.normalAgain.native.rect,states.normal.native.rect);
 check("focus mode increases the actual native area, retains window order and restores the original bounds",{normal:states.normal.ratio,focus:states.focus.ratio});
 await button(main,"专注窗口").click();
 await button(main,"退出专注").waitFor();
 await dockedPlacement(targetA);
 await main.keyboard.press("Escape");
 await button(main,"专注窗口").waitFor();
 assert.deepEqual((await dockedPlacement(targetA)).rect,states.normal.native.rect);
 const focusChecks=[];
 for(const [trigger,title] of [["会话详情","软件会话详情"],["操作记录","软件操作记录"],["登记与许可","软件登记与 AI 许可"]]) {
  if(focusChecks.length) {
   await button(main,"嵌回忆涟千言").click();
   await mode("embedded");
   await dockedPlacement(targetA);
  }
  const opener=button(main,trigger);
  await opener.click();
  const dialog=main.getByRole("dialog",{name:title,exact:true});
  await dialog.waitFor();
  await mode("independent");
  assert.deepEqual(nativePlacement(targetA),placements.originalA);
  assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)),title+" should receive keyboard focus");
  await shot("catalog-"+title+".png");
  await main.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  const restored=await until(()=>opener.evaluate(el=>el===document.activeElement),Boolean,title+" restores focus to its trigger",3000).catch(()=>false);
  focusChecks.push({title,restored,focused:await main.evaluate(()=>document.activeElement?.getAttribute("aria-label")||document.activeElement?.tagName)});
 }
 await writeFile(join(evidence,"catalog-modal-focus.json"),JSON.stringify(focusChecks,null,2));
 await release();
 const end=await snapshot();
 assert.equal(end.sessions.length,1);
 assert.equal(end.sessions[0].state,"released");
 assert.deepEqual(nativePlacement(targetA),placements.originalA);
 await writeFile(join(evidence,"desktop-native-placements.json"),JSON.stringify(placements,null,2));
 await shot("catalog-released.png");
 check("disconnecting from the management page leaves the application running at its saved position");
 assert.ok(focusChecks.every(item=>item.restored),JSON.stringify(focusChecks));
 check("details, history and permission dialogs preserve native placement and return focus on Escape");
 await button(main,"登记软件").click();
 const form=main.getByRole("dialog",{name:"登记软件",exact:true});
 await form.getByLabel("软件名称",{exact:true}).fill("备用验收窗口");
 await form.getByLabel("适配类型").selectOption("generic_fixture");
 await form.getByLabel("程序 EXE 绝对路径").fill(targetBinary);
 await button(form,"保存登记").click();
 await form.waitFor({state:"hidden"});
 await main.reload({waitUntil:"domcontentloaded"});
 const library=main.getByRole("complementary",{name:"软件库"});
 await library.waitFor();
 assert.equal(await button(main,"软件列表").getAttribute("aria-expanded"),"true");
 const rows=library.locator(".software-list-item");
 assert.equal(await rows.count(),2);
 const search=library.getByLabel("搜索登记软件",{exact:true});
 await search.fill("备用验收");
 await until(()=>rows.count(),n=>n===1,"one matching registration");
 await search.fill("没有这个软件");
 await button(library,"清除筛选").click();
 assert.equal(await rows.count(),2);
 assert.ok(await search.evaluate(el=>document.activeElement===el));
 await rows.first().focus();
 await main.keyboard.press("ArrowDown");
 assert.ok(await rows.last().evaluate(el=>document.activeElement===el));
 await main.keyboard.press("Enter");
 await until(()=>rows.last().getAttribute("aria-pressed"),value=>value==="true","software selection by keyboard");
 await shot("catalog-multiple.png");
 check("a fresh multi-registration catalog opens expanded and supports filtering, clearing and keyboard selection");
}
