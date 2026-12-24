import assert from "node:assert/strict";
import {join} from "node:path";

function luminance(color) {
  const channels=color.match(/[\d.]+/g).map(Number);
  assert.equal(channels.length,3,"selection must be opaque");
  return channels.map(channel=>{
    const x=color.startsWith("color(srgb ")?channel:channel/255;
    return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4;
  }).reduce((total,v,i)=>total+v*[0.2126,0.7152,0.0722][i],0);
}

export async function checkTextSelection(page,evidenceDir){
  const answer=page.locator(".conversation-message-assistant").last();
  const text=answer.locator("p").filter({hasText:"项目组关注的重点"});
  await text.waitFor();
  const results=[];
  for(const scheme of ["light","dark"]){
    await page.emulateMedia({colorScheme:scheme,reducedMotion:"reduce"});
    await page.waitForFunction(s=>document.documentElement.dataset.colorScheme===s,scheme);
    await answer.scrollIntoViewIfNeeded();
    await text.evaluate(el=>{
      const end=Array.from(el.closest(".conversation-message-assistant").querySelectorAll("p")).find(p=>p.textContent.includes("下一步"));
      const range=document.createRange();
      range.setStartBefore(el);range.setEndAfter(end);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    assert.match(await page.evaluate(()=>window.getSelection().toString()),/评审记录/);
    await answer.screenshot({path:join(evidenceDir,"selection-"+scheme+".png"),animations:"disabled"});
    const selectors=[".conversation-message-assistant p",".conversation-message-assistant strong",".conversation-message-assistant code",".conversation-message-assistant a",".conversation-message-user p",".reply-receipt p",".composer-textarea",".history-search input"];
    const colors=await page.evaluate(list=>list.map(selector=>{
      const el=document.querySelector(selector);
      if(!el)throw new Error("missing "+selector);
      const style=getComputedStyle(el,"::selection");
      return [style.color,style.backgroundColor];
    }),selectors);
    const ratios=colors.map(([fg,bg])=>{
      const a=luminance(fg),b=luminance(bg);
      return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    });
    const lowest=Math.min(...ratios);
    console.log("selection",scheme,colors[0],lowest.toFixed(2));
    assert.ok(lowest>=7,"selection contrast below 7 on "+selectors[ratios.indexOf(lowest)]);
    assert.ok(colors.every(pair=>pair.join()===colors[0].join()),"selection should match between text and controls");
    results.push(scheme+" "+lowest.toFixed(2));
  }
  await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
  await page.waitForFunction(()=>document.documentElement.dataset.colorScheme==="light");
  return "聊天正文、粗体、链接、行内代码、输入框和回复选区对比度 "+results.join(", ");
}

export async function checkSelectionActions({page,composer,shoot,checks,requests}) {
  const answer = page.locator(".conversation-message-assistant").last();
  const line = answer.getByText("已按你的两次补充整理好方案。",{exact:true});
  const actions = page.getByRole("group",{name:"选中文字操作"});
  const preview = page.getByRole("button",{name:"查看和编辑引用"});
  const quote = actions.getByRole("button",{name:"引用选中内容追问"});
  const copy = actions.locator("[data-copy]");
  const draft = "请展开说明";
  const count = requests.filter(p=>p==="/api/chat").length;
  await page.evaluate(()=>{
    window.testWrites=[];
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{async writeText(text){
      if (window.failClipboard) throw Error("clipboard test");
      window.testWrites.push(text);
    }}});
  });
  const drag = async () => {
    await page.evaluate(()=>getSelection().removeAllRanges());
    await line.scrollIntoViewIfNeeded();
    const {x,y,end} = await line.evaluate(el=>{
      const range=document.createRange();
      range.setStart(el.firstChild,4); range.setEnd(el.firstChild,8);
      const box=range.getBoundingClientRect();
      return {x:box.left+1,end:box.right-1,y:box.top+box.height/2};
    });
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(end,y,{steps:5});
    assert.equal(await actions.count(),0);
    await page.mouse.up();
    await actions.waitFor();
    assert.equal(await page.evaluate(()=>getSelection().toString()),"两次补充");
  };
  await composer.fill(draft);
  await drag();
  await shoot("selection-actions");
  await page.evaluate(()=>window.failClipboard=true);
  await copy.click();
  await actions.getByText("重试").waitFor();
  await page.evaluate(()=>window.failClipboard=false);
  await copy.click();
  await actions.getByText("已复制").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testWrites),["两次补充"]);
  await page.keyboard.press("Escape");
  await actions.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>getSelection().toString()),"两次补充");
  const erase=answer.getByRole("button",{name:"删除这条回答"});
  const beforeCopy=await erase.boundingBox();
  await answer.getByRole("button",{name:"复制回答",exact:true}).click();
  await answer.getByRole("button",{name:"已复制",exact:true}).waitFor();
  assert.deepEqual(await erase.boundingBox(),beforeCopy);
  assert.deepEqual(await page.evaluate(()=>window.testWrites),["两次补充","两次补充"]);
  checks.push("鼠标拖选结束才出现工具条，模拟剪贴板失败重试、Esc 退出与底部复制片段");

  await drag();
  await page.keyboard.press("Tab");
  assert(await quote.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Enter");
  await preview.waitFor();
  assert.match(await preview.innerText(),/两次补充/);
  assert.equal(await composer.inputValue(),draft);
  assert(await composer.evaluate(el=>el===document.activeElement));
  await shoot("quote");
  await drag();
  await quote.click();
  assert.doesNotMatch(await preview.innerText(),/2 段引用/);
  await page.getByRole("button",{name:"移除引用",exact:true}).click();
  assert.equal(await composer.inputValue(),draft);
  assert(await composer.evaluate(el=>el===document.activeElement));
  checks.push("键盘进入选区工具条，引用去重、移除后保留草稿与焦点");
  await answer.getByRole("button",{name:"引用追问",exact:true}).click();
  await preview.waitFor();
  assert.match(await preview.innerText(),/已按你的两次补充.*下一步/s);
  assert(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.getByRole("button",{name:"移除引用",exact:true}).click();
  assert.equal(await composer.inputValue(),draft);

  for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]){
    await page.setViewportSize({width,height});
    await page.emulateMedia({colorScheme:width<700?"dark":"light",reducedMotion:"reduce"});
    await page.waitForFunction(s=>document.documentElement.dataset.colorScheme===s,width<700?"dark":"light");
    const large = width===960 ? await page.addStyleTag({content:
      ":root { font-size:18px !important; --font-size-control:18px !important; --font-size-reading:22px !important; --font-size-body:22px !important }"
    }) : null;
    await drag();
    const bar=await actions.boundingBox(), text=await line.boundingBox();
    assert(bar.x>=0 && bar.x+bar.width<=width && bar.y>=0 && bar.y+bar.height<=height);
    assert(bar.y+bar.height<=text.y+4 || bar.y>=text.y+text.height-4);
    assert(await actions.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(large){
      assert.equal(await copy.evaluate(el=>getComputedStyle(el).fontSize),"18px");
      await shoot("selection-large");
      await large.evaluate(el=>el.remove());
    }
    if(width===390)await shoot("selection-narrow");
    if(width===640){
      const list=page.locator(".conversation-message-list");
      await list.evaluate(el=>el.scrollTop=0);
      await actions.waitFor({state:"hidden"});
      await list.evaluate(el=>el.scrollTop=el.scrollHeight);
    }else await page.keyboard.press("Escape");
  }
  await answer.getByRole("button",{name:"引用追问",exact:true}).click();
  await preview.waitFor();
  assert.match(await preview.innerText(),/两次补充/);
  await answer.locator("strong").first().evaluate(el=>{
    const range=document.createRange();range.selectNodeContents(el);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  });
  await quote.click();
  await preview.filter({hasText:"2 段引用"}).waitFor();
  await preview.click();
  const editor=page.getByRole("dialog",{name:"查看和编辑引用"});
  await editor.waitFor();
  await shoot("quote-editor-narrow");
  await editor.getByRole("button",{name:"移除第 1 段引用"}).click();
  await editor.getByRole("textbox").fill("成本和风险");
  await editor.getByRole("button",{name:"完成",exact:true}).click();
  assert.equal(await composer.inputValue(),draft);
  assert(await composer.evaluate(el=>el===document.activeElement));
  await shoot("quote-narrow");
  await page.setViewportSize({width:1386,height:790});
  await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
  await page.getByRole("button",{name:"今日计划",exact:true}).click();
  await page.waitForURL("**/today"); await page.goBack({waitUntil:"domcontentloaded"});
  await preview.filter({hasText:"成本和风险"}).waitFor();
  assert.equal(await composer.inputValue(),draft);
  assert.equal(requests.filter(p=>p==="/api/chat").length,count);
  checks.push("五种宽高、放大字号、深浅主题、多段编辑、切页恢复，手动发送之前未发起请求");
}
