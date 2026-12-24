import assert from "node:assert/strict";
import {join} from "node:path";

export async function verifyGlass({widget,panel,settings,invoke,main,output,report,until}){
  const board=widget.locator(".dw-workbench");
  const button=name=>settings.getByRole("button",{name,exact:true});
  const clock=widget.locator('[data-kind="clock"]').first();
  const card=widget.locator('[data-kind="agenda"]').first();
  const preview=settings.locator(".dw-material-demo");
  if(await settings.locator(".ds-adjust:not([open])").count())await settings.locator(".ds-adjust summary").click();
  assert.equal(await board.getAttribute("data-material"),"liquid");
  await assert.rejects(invoke(main,"desktop_workbench_glass"));
  // Verify the native sampler's format without saving the actual wallpaper.
  const palette=await widget.evaluate(async()=>{
    const bytes=new Uint8Array(await window.__TAURI_INTERNALS__.invoke("desktop_workbench_glass"));
    return {length:bytes.length,variance:new Set(bytes).size>1};
  });
  assert.equal(palette.length,120*68*3);
  await clock.locator("canvas[data-ready]").waitFor({state:"attached"});
  await card.locator("canvas[data-ready]").waitFor({state:"attached"});
  await preview.scrollIntoViewIfNeeded();
  await preview.locator(".dw-sample-time canvas[data-ready]").waitFor({state:"attached"});
  await settings.locator(".dw-style-inline").screenshot({path:join(output,"液态玻璃设置.png"),animations:"disabled"});
  const bounds=await card.boundingBox();
  const digits=await panel.locator(".dwa-row .due-badge strong").evaluateAll(nodes=>nodes.map(n=>({
    tone:n.parentElement.dataset.when,size:parseFloat(getComputedStyle(n).fontSize),
    fits:n.parentElement.scrollWidth<=n.parentElement.clientWidth+1,
  })));
  assert.equal(digits.length,8);
  assert(digits.every(d=>d.fits && d.size>=16));
  assert(digits.some(d=>d.size>=20));
  const initial=await card.locator(".dwa-tabs [aria-pressed=true]").innerText();
  await button("磨砂玻璃").click();
  await until("frosted synced",async()=>await board.getAttribute("data-material")==="frosted");
  assert.equal(await card.locator(".dw-lens").isVisible(),false);
  await button("液态玻璃").click();
  await until("liquid synced",async()=>await board.getAttribute("data-material")==="liquid");
  await button("暮色").click();
  await until("night synced",async()=>await board.getAttribute("data-appearance")==="dark");
  await preview.locator(".dw-sample-time canvas[data-ready]").waitFor({state:"attached"});
  await settings.locator(".dw-style-inline").screenshot({path:join(output,"暮色玻璃设置.png"),animations:"disabled"});
  await card.screenshot({path:join(output,"暮色截止.png"),animations:"disabled"});
  const effects=settings.getByRole("checkbox",{name:"动态光效"});
  await effects.uncheck();
  await until("motion off",async()=>await board.getAttribute("data-motion")==="false");
  await effects.check();
  await button("通透").click();
  await until("restore glass",async()=>await board.getAttribute("data-appearance")==="glass");
  await card.locator("canvas[data-ready]").waitFor({state:"attached"});
  assert.deepEqual(await card.boundingBox(),bounds);
  assert.equal(await card.locator(".dwa-tabs [aria-pressed=true]").innerText(),initial);
  await widget.mouse.move(bounds.x+28,bounds.y+28);
  await until("pointer light",async()=>card.locator(".dw-lens").evaluate(node=>!!node.style.getPropertyValue("--lx")));
  await widget.mouse.move(1,1);
  report.glass={palette,digits,positionStable:true};
  report.steps.push("壁纸色板仅供组件窗口读取，材质、主题与动态设置跨窗口同步，桌面位置和选中分类不变，倒计时尺寸及可见范围通过");
}
