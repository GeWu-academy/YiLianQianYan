import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

// Use the release WebView with an empty profile. Never choose an executable or
// invoke a host file picker. Keep screenshots and measurements inside QA output.
export async function checkSoftwareRegistration(page, output, report) {
  const empty=page.getByText("尚未登记软件",{exact:true}).first();
  const register=page.getByRole("button",{name:"登记软件",exact:true}).first();
  const editor=page.getByRole("dialog",{name:"登记软件",exact:true});
  const cancel=editor.getByRole("button",{name:"取消",exact:true});
  const save=editor.getByRole("button",{name:"保存登记",exact:true});
  const executable=editor.getByLabel("程序 EXE 绝对路径",{exact:true});
  await empty.waitFor();
  await register.waitFor();
  report.emptyProfile=true;

  const measure=async control=>control.evaluate(async button=>{
    await document.fonts.ready;
    // WebView snapshots can otherwise capture the dialog halfway through its entrance.
    await Promise.allSettled(document.getAnimations()
      .filter(animation=>animation.effect?.getComputedTiming().endTime < 1200)
      .map(animation=>animation.finished));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const {left,right,top,bottom}=button.getBoundingClientRect();
    const center=document.elementFromPoint((left+right)/2,(top+bottom)/2);
    const area=button.closest('[role="dialog"]')??document.documentElement;
    return {width:innerWidth,height:innerHeight,horizontal:area.scrollWidth-area.clientWidth,
      fits:left>=0&&top>=0&&right<=innerWidth+1&&bottom<=innerHeight+1,hit:button.contains(center)};
  });
  const verify=sample=>{
    assert.ok(sample.fits && sample.hit && sample.horizontal<=1,"software action must fit the viewport and receive clicks: "+JSON.stringify(sample));
  };
  const checkBlank=async()=>{
    await editor.waitFor();
    assert.equal(await executable.inputValue(),"");
    assert.ok(await save.isDisabled(),"a blank path cannot be registered");
    const permissions=await editor.locator('input[type="checkbox"]').evaluateAll(inputs=>
      inputs.map(input=>({checked:input.checked,disabled:input.disabled})));
    assert.equal(permissions.length,4);
    assert.ok(permissions.every(option=>!option.checked),"no permission is preselected");
    assert.equal(permissions.filter(option=>option.disabled).length,0,"AI permissions can be enabled directly");
    const boxes=editor.locator('input[type="checkbox"]');
    await boxes.nth(3).check();
    assert.deepEqual(await boxes.evaluateAll(inputs=>inputs.map(el=>el.checked)),[true,false,false,true]);
    await boxes.first().uncheck();
    assert.deepEqual(await boxes.evaluateAll(inputs=>inputs.map(el=>el.checked)),[false,false,false,false]);
    report.linkedPermissions=true;
    return permissions.length;
  };
  report.entry=await measure(register);
  verify(report.entry);
  await page.screenshot({path:join(output,"软件挂载入口.png"),animations:"disabled"});
  await register.click();
  report.uncheckedOptions=await checkBlank();
  report.editor=await measure(cancel);
  verify(report.editor);
  await editor.screenshot({path:join(output,"软件登记弹窗.png"),animations:"disabled"});
  await executable.fill("未保存的草稿.txt");
  assert.ok(await save.isDisabled(),"a non-program path cannot be registered");
  await editor.getByText(/完整绝对路径/).first().waitFor();
  await editor.screenshot({path:join(output,"软件登记-校验提示.png"),animations:"disabled"});
  report.invalidPathBlocked=true;
  await cancel.click();
  await editor.waitFor({state:"hidden"});
  assert.ok(await empty.isVisible());
  report.cancelledWithoutSaving=true;

  // Emulate only the manager WebView. The desktop window and monitor do not move.
  const cdp=await page.context().newCDPSession(page);
  const deviceScaleFactor=await page.evaluate(()=>devicePixelRatio);
  const capture=async name=>{
    const shot=await cdp.send("Page.captureScreenshot",{format:"png"});
    await writeFile(join(output,name),Buffer.from(shot.data,"base64"));
  };
  report.responsive=[];
  try {
    for(const [width,height] of [[960,640],[640,480]]){
      await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
      await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,[width,height]);
      await empty.waitFor();
      const sample=await measure(register);
      report.responsive.push(sample);
      verify(sample);
      await capture(`软件挂载-${width}x${height}.png`);
    }
    await register.focus();
    await page.keyboard.press("Enter");
    await checkBlank();
    report.narrowEditor=await measure(cancel);
    verify(report.narrowEditor);
    await capture("软件登记-640x480.png");
    const observe=editor.locator('input[type="checkbox"]:enabled').first();
    const controls=await editor.locator("input:enabled,select:enabled,button:enabled").count();
    let tabs=0;
    while (tabs<=controls && !await observe.evaluate(element=>element===document.activeElement)) {
      await page.keyboard.press("Tab");
      assert.ok(await editor.evaluate(el=>el.contains(document.activeElement)),"Tab stays inside registration");
      tabs++;
    }
    assert.ok(await observe.evaluate(el=>el===document.activeElement && !el.checked));
    report.permissionFocus=await measure(observe);
    verify(report.permissionFocus);
    verify(await measure(cancel));
    await capture("软件许可-640x480.png");
    await page.keyboard.press("Escape");
    await editor.waitFor({state:"hidden"});
    await empty.waitFor();
    report.keyboard={open:"Enter",tabs,cancel:"Escape",returnedToTrigger:await register.evaluate(el=>el===document.activeElement)};
    assert.ok(report.keyboard.returnedToTrigger,"Escape restores focus to the registration button");
  }finally{
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
  await page.waitForFunction(({width,height})=>innerWidth===width && innerHeight===height,report.entry);

  const categories=page.getByRole("navigation",{name:"软件分类",exact:true});
  const desktop=categories.getByRole("link",{name:"桌面软件",exact:true});
  const channels=categories.getByRole("link",{name:"消息渠道",exact:true});
  assert.equal(await desktop.getAttribute("aria-current"),"page");
  await channels.click();
  await page.waitForURL(url=>url.pathname==="/software/channels");
  await channels.and(page.locator('[aria-current="page"]'))
    .or(page.getByRole("button",{name:"会话",exact:true})).first().waitFor();
  if (!await desktop.isVisible()) await page.getByRole("button",{name:"会话",exact:true}).click();
  assert.equal(await channels.getAttribute("aria-current"),"page");
  await desktop.click();
  await page.waitForURL(url=>url.pathname==="/software");
  await empty.waitFor();
  report.channelRoundTrip=true;
}
