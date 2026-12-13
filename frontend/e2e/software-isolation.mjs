import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

export async function checkSoftwareIsolation({main,browser,snapshot,targetBinary,shot,check,until,evidence,api,isolated,verifyGateway,verifyWork}) {
 const button=name=>main.getByRole("button",{name,exact:true});
 await button("添加软件").click();
 const dialog=main.getByRole("dialog",{name:"登记软件",exact:true});
 await dialog.getByLabel("软件名称",{exact:true}).fill("隔离验收程序");
 await dialog.getByLabel("适配类型").selectOption("generic_fixture");
 await dialog.getByLabel("程序 EXE 绝对路径").fill(targetBinary);
 await dialog.getByRole("checkbox",{name:"允许 AI 观察已连接窗口的控件名称与结构"}).check();
 if(verifyWork) await dialog.getByRole("checkbox",{name:"允许 AI 请求控件操作"}).check();
 await dialog.getByRole("button",{name:"保存登记",exact:true}).click();
 await main.getByRole("link",{name:"隔离验收程序",exact:true}).click();
 await button("启动程序…").click();
 await main.getByRole("radio",{name:"隔离桌面"}).check();
 await shot("isolation-launch.png");
 await button("确认启动此 EXE").click();
 const started=await until(snapshot,value=>value.sessions.length>0 || value.history.some(op=>op.action==="launch" && !["running","verified"].includes(op.state)),"isolated window launch finished");
 const session=started.sessions[0];
 const record=started.registrations[0];
 const identity=session?.window.identity ?? (await api("POST","/api/software/registrations/"+record.id+"/discover",{})).candidates.find(c=>c.identity.class_name==="YiLianSoftwareOwnedFixture")?.identity;
 assert.ok(identity,JSON.stringify(started.history));
 const probe=action=>JSON.parse(execFileSync("python",["-X","utf8",join(import.meta.dirname,"desktop-window-probe.py"),"isolated-"+action,
     String(identity.pid),identity.hwnd,targetBinary,isolated],{encoding:"utf8",windowsHide:true}).trim());
 try {
  assert.ok(session,JSON.stringify(started.history));
  assert.equal(session.window.mode,"isolated");
  assert.equal(session.launched_by_host,true);
  assert.equal(session.window.embedding_supported,false);
  const native=probe("check");
  await writeFile(join(evidence,"desktop-witness.json"),JSON.stringify(native,null,2));
  check("new HWND belongs only to the isolated Win32 desktop and is absent from the host desktop",native);
  await button("桌面位置").click();
  await button("进入隔离桌面").waitFor();
  await shot("desktop-location.png");
  await button("固定到桌面").click();
  const page=await until(()=>browser.contexts().flatMap(context=>context.pages()).find(item=>item.url().includes("/floating/desktop-widget")),Boolean,"desktop widget");
  const preview=page.getByRole("region",{name:"隔离验收程序 桌面预览"});
  await preview.waitFor();
  const img=preview.getByRole("img",{name:"隔离验收程序 窗口画面",exact:true});
  await img.waitFor();
  assert.ok(await img.evaluate(async node=>{await node.decode();return node.naturalWidth>100&&node.naturalHeight>100;}));
  await preview.screenshot({path:join(evidence,"desktop-pin.png")});
  const before=await preview.boundingBox();
  const handle=preview.getByRole("button",{name:"移动预览"});
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await until(()=>preview.boundingBox(),box=>box.x===before.x-12,"wallpaper widget moved by keyboard");
  await preview.getByRole("button",{name:"暂停预览"}).click();
  await img.waitFor({state:"hidden"});
  await preview.getByRole("button",{name:"继续预览"}).click();
  await img.waitFor();
  check("authorized client pixels reach a wallpaper widget, pause and resume");
  const monitor=main.getByRole("switch",{name:"后台监管"});
  await monitor.click();
  const status=async()=> {
   const live=await snapshot();
   const current=live.sessions.find(row=>row.id===session.id);
   if(current?.state!=="active") return {interrupted:current?.last_error ?? current?.state,window:current?.window};
   return live.monitors[0];
  };
  await until(status,info=>info?.content_state==="watching" && info.checked_at,"isolated UI Automation monitor ready");
  probe("toggle");
  const event=await until(status,info=>info?.latest_content?.kind==="window_content_changed" && !info.latest_content.explaining,"checkbox changes reached the monitor");
  await writeFile(join(evidence,"monitor.json"),JSON.stringify(event,null,2));
  assert.equal(event.latest_content.explanation,"Controlled software verification");
  check("real isolated checkbox change reaches authorized UIA and the loopback model");
  if (verifyGateway) await verifyGateway(record,session);
  const activity=main.locator(".sw-monitor-details");
  const summary=activity.locator("summary").filter({hasText:event.latest_content.summary});
  await summary.waitFor();
  assert.equal(await activity.evaluate(el=>el.open),false);
  await shot("isolated-monitor.png");
  await summary.click();
  const explanation=activity.locator("p").filter({hasText:event.latest_content.explanation});
  await explanation.waitFor();
  const metrics=await explanation.evaluate(el=>{
   const range=document.createRange();
   range.selectNodeContents(el);
   const text=range.getBoundingClientRect();
   const clippedBy=[];
   for(let p=el;p;p=p.parentElement){
    const style=getComputedStyle(p), box=p.getBoundingClientRect();
    if ((style.overflowY!=="visible" && (text.top<box.top-1 || text.bottom>box.bottom+1))
     || (style.overflowX!=="visible" && (text.left<box.left-1 || text.right>box.right+1))) clippedBy.push(p.className || p.tagName);
   }
   return {text:el.textContent,visible:text.top>=0&&text.left>=0&&text.right<=innerWidth+1&&text.bottom<=innerHeight+1,
    clippedBy,rect:[text.left,text.top,text.right,text.bottom],viewport:[innerWidth,innerHeight]};
  });
  await writeFile(join(evidence,"monitor-reading.json"),JSON.stringify(metrics,null,2));
  await shot("isolated-monitor-expanded.png");
  assert.ok(metrics.visible && metrics.clippedBy.length===0,JSON.stringify(metrics));
  assert.equal(await activity.evaluate(el=>el.open),true);
  await summary.click();
  await explanation.waitFor({state:"hidden"});
  check("the collapsed monitor summary expands to a fully readable model explanation and folds back on click");
  if(verifyWork) {
    const before=probe("check");
    assert.equal(before.checked,1);
    await verifyWork(record,session);
    const after=probe("check");
    assert.equal(after.checked,0);
    assert.equal(after.hwnd,before.hwnd);
    const current=await snapshot();
    const receipt=current.history.filter(op=>op.action==="control" && op.session_id===session.id);
    assert.equal(receipt.length,1);
    assert.equal(receipt[0].state,"verified");
    const proof=current.capability_evidence.find(item=>item.session_id===session.id);
    assert.equal(proof.entries.find(item=>item.dimension==="background_interaction").status,"verified");
    await writeFile(join(evidence,"work-verified.json"),JSON.stringify({before,after,receipt,proof},null,2));
    await main.getByText("已核实后台控件操作",{exact:true}).waitFor();
    await shot("background-work.png");
    check("approved background control read back from the same isolated HWND without desktop switch");
  }
  await button("断开会话…").click();
  await main.getByRole("dialog",{name:"断开软件会话"}).getByRole("button",{name:"确认断开"}).click();
  const released=await until(snapshot,s=>s.sessions[0]?.state==="released"&&!s.preview_session_id&&s.monitors.length===0,"monitor and pin removed on release");
  await preview.waitFor({state:"hidden"});
  assert.equal(released.registrations[0].allow_actions,!!verifyWork);
  assert.equal(released.registrations[0].allow_content,false);
  assert.equal(released.registrations[0].allow_window_ocr,false);
  assert.equal(await api("GET","/api/software/desktop-preview"),null);
  check("release stops monitoring, removes the desktop preview and keeps the test process alive",probe("check"));
 } catch (error) {
  const live=await snapshot().catch(()=>null);
  await writeFile(join(evidence,"before-cleanup.json"),JSON.stringify({live,probe:probe("check")},null,2));
  throw error;
 } finally {
  probe("close");
 }
}
