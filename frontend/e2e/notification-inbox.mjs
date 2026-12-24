import assert from "node:assert/strict";
import {join} from "node:path";

export async function runNotificationInbox({page, frontendPort, evidenceDir}) {
  page.setDefaultTimeout(9000);
  page.setDefaultNavigationTimeout(45000);
  const checks = [];
  const shoot = (name, locator=page) => locator.screenshot({path:join(evidenceDir,name+".png"),animations:"disabled"});
  const button = name => page.getByRole("button",{name,exact:true});
  const dialog = page.getByRole("dialog",{name:"本机通知"});
  const rows = dialog.locator(".inbox-list button");
  const bell = button("本机通知");
  const observed = (hour,minute,second) => new Date().setHours(hour,minute,second,0);
  const times = [observed(9,10,20),observed(9,13,2),observed(9,14,32),observed(9,14,43)];
  const fixture = (id,kind,registration_id,at) => ({
    type:"software.monitor.alert",id:"event-"+id,timestamp:at,namespace:"software",schema_version:1,source:"test",
    payload:{registration_id,software_name:registration_id==="wx"?"微信":"项目助手",
      alert:{id,kind,observed_at:at,summary:"检测变化",explaining:false,explanation:"不应出现在通知中"}}
  });
  const messages = times.map((t,i)=>fixture("wx-"+i,"wechat_messages_received","wx",t));
  const last = messages[3];
  const snapshot = {
    available:true, sessions:[], history:[],
    registrations:[{id:"wx",name:"微信",adapter:"wechat"},{id:"proj",name:"项目协作工具",adapter:"generic"}],
    monitors:[{registration_id:"wx",state:"watching",latest:{id:"other",explanation:"无关的旧摘要"},
      latest_content:{...last.payload.alert,explanation:"项目组已更新会议安排，具体时间请在微信中核对。"}}]
  };
  const requests=[];
  await page.route("**/api/software",route=>{
    requests.push(route.request().method());
    return route.fulfill({json:snapshot,headers:{"access-control-allow-origin":"*"}});
  });
  // Only the incoming stream and desktop bridge are simulated. Never start or control a Windows app.
  await page.addInitScript(()=>{
    sessionStorage.setItem("yilian.setup.deferred","true");
    const original=window.fetch.bind(window);
    window.fetch=(url,init)=>{
      if(typeof url==="string" && new URL(url,location.href).pathname==="/api/events"){
        const stream=new ReadableStream({start(controller){
          window.emitTestEvents=events=>controller.enqueue(new TextEncoder().encode(events.map(e=>"data: "+JSON.stringify(e)+"\n\n").join("")));
        }});
        return Promise.resolve(new Response(stream,{headers:{"Content-Type":"text/event-stream"}}));
      }
      return original(url,init);
    };
  });
  await page.goto("http://127.0.0.1:"+frontendPort+"/chat",{waitUntil:"domcontentloaded"});
  await page.locator(".desktop-taskbar").waitFor();
  await page.waitForFunction(()=>!!window.emitTestEvents);
  await page.evaluate(()=>{
    window.testCalls=[];
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},
      transformCallback:()=>1,unregisterCallback:()=>{},
      async invoke(cmd,args){window.testCalls.push([cmd,args]);return cmd==="desktop_windows_list"?[]:null;}
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.dispatchEvent(new Event("yilian:inbox"));
  });
  await bell.click();
  await dialog.getByText("暂无提醒").waitFor();
  assert.equal(await dialog.locator("textarea,input").count(),0);
  const closeButton=button("关闭本机通知");
  async function checkCloseButton(label, expectedSize=36) {
    await closeButton.hover();
    const bounds=await closeButton.boundingBox();
    const icon=await closeButton.locator("svg:visible").boundingBox();
    await page.screenshot({path:join(evidenceDir,"close-"+label+".png"),animations:"disabled",
      clip:{x:bounds.x-12,y:bounds.y-10,width:bounds.width+24,height:bounds.height+20}});
    console.log("close",label,bounds.width,bounds.height,icon.width,icon.height);
    assert.equal(bounds.width,expectedSize);
    assert.equal(bounds.height,expectedSize);
    assert(Math.abs(icon.x+icon.width/2-bounds.x-bounds.width/2)<1);
    assert(Math.abs(icon.y+icon.height/2-bounds.y-bounds.height/2)<1);
  }
  await checkCloseButton("light");
  await closeButton.click();
  await dialog.waitFor({state:"hidden"});
  assert(await bell.evaluate(el=>el===document.activeElement));
  await bell.press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Tab");
  assert(await closeButton.evaluate(el=>el===document.activeElement && el.matches(":focus-visible")));
  await shoot("close-keyboard",dialog);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await page.evaluate(events=>window.emitTestEvents(events),[...messages,last,{...last,type:"software.monitor.explained",id:"explained"}]);
  await bell.locator("b",{hasText:"1"}).waitFor();
  await page.locator(".cyrene-toast").filter({hasText:"微信新消息"}).waitFor();
  assert.equal(await page.locator(".cyrene-toast").count(),1);
  assert.equal(await page.getByText("不应出现在通知中",{exact:false}).count(),0);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("yilian.inbox.v1")).length),4);
  await bell.click();
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);
  assert.match(await rows.first().innerText(),/4 次/);
  await shoot("wechat-group",dialog);
  checks.push("同一软件 4 次提醒合成 1 行，重复事件与解释不重复计数");
  await page.evaluate(events=>window.emitTestEvents(events),[
    fixture("unread","unread_increased","proj",observed(9,5,1)),
    fixture("win","notification_received","proj",observed(8,31,0)),
    fixture("ignored","window_content_changed","wx",observed(9,15,1)),
  ]);
  await rows.nth(2).waitFor();
  await rows.filter({hasText:"项目协作工具"}).first().waitFor();
  assert.equal(await rows.count(),3);
  await shoot("inbox",dialog);
  await rows.first().click();
  const detail=page.getByRole("article",{name:"提醒详情"});
  await detail.getByText("AI 摘要").waitFor();
  assert.equal(await page.locator(".cyrene-toast").count(),0);
  assert.match(page.url(),/desktop\/apps\/wx\/notifications\/wx-3/);
  assert.equal(await detail.locator("ol li").count(),4);
  assert(!/无关的旧摘要/.test(await detail.innerText()));
  assert.equal(await bell.locator("b").innerText(),"2");
  await shoot("detail",detail);
  assert(!await page.evaluate(()=>window.testCalls.some(([cmd])=>cmd==="native_software_bind" || cmd==="notify_local")));
  assert(requests.every(method=>method==="GET"));
  assert(!await page.evaluate(()=>/不应出现在通知中|更新会议安排/.test(localStorage.getItem("yilian.inbox.v1"))));
  checks.push("详情匹配告警 ID、时间线和摘要，未挂载软件或保存正文");
  await button("返回通知").click();
  await dialog.waitFor();
  await dialog.getByRole("tab",{name:/未读/}).click();
  assert.equal(await rows.count(),2);
  await button("全部已读").click();
  await dialog.getByText("没有未读提醒").waitFor();
  await dialog.getByRole("tab",{name:"全部",exact:true}).click();
  await bell.locator("b").waitFor({state:"hidden"});
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  await page.waitForFunction(()=>document.documentElement.dataset.colorScheme==="dark");
  for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]){
    await page.setViewportSize({width,height});
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=innerHeight));
    assert(await rows.evaluateAll(items=>items.every(el=>el.scrollWidth<=el.clientWidth+1)));
  }
  await checkCloseButton("dark");
  const compactText=await page.addStyleTag({content:":root { font-size: 16px !important; }"});
  await checkCloseButton("compact");
  await compactText.evaluate(el=>el.remove());
  const largeText=await page.addStyleTag({content:":root { font-size: 22px !important; }"});
  await checkCloseButton("large",44);
  await largeText.evaluate(el=>el.remove());
  checks.push("关闭按钮保持方形、图标居中，点击和 Esc 关闭后恢复焦点");
  await shoot("narrow",dialog);
  await rows.first().click();
  await detail.getByText("AI 摘要").waitFor();
  await shoot("detail-narrow",detail);
  await button("返回通知").click();
  await button("通知设置").click();
  const settings=page.getByRole("dialog",{name:"通知设置"});
  assert.equal(await settings.getByRole("switch").count(),4);
  await settings.getByRole("switch",{name:"小涟跟进"}).check();
  await settings.getByRole("switch",{name:"小涟跟进"}).uncheck();
  await shoot("settings-narrow",settings);
  await button("自定义通知").click();
  await page.getByRole("textbox",{name:"内容"}).fill("测试草稿");
  await button("返回设置").click();
  await button("自定义通知").click();
  assert.equal(await page.getByRole("textbox",{name:"内容"}).inputValue(),"测试草稿");
  await button("返回设置").click();
  await button("清空提醒").click();
  await button("取消").click();
  await button("返回提醒").click();
  assert.equal(await rows.count(),3);
  await button("通知设置").click();
  await button("清空提醒").click();
  await button("确认清空").click();
  await dialog.getByText("暂无提醒").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert(await bell.evaluate(el=>el===document.activeElement));
  checks.push("返回列表、仅未读、清空确认、保留草稿、焦点恢复、5 种窗口尺寸与深色模式");
  await page.setViewportSize({width:640,height:480});
  await bell.click();
  await page.evaluate(events=>window.emitTestEvents(events),Array.from({length:21},(_,i)=>
    fixture("older-"+i,"wechat_messages_received","old-"+i,observed(10,20-i,0))));
  await rows.nth(20).waitFor();
  assert(await dialog.evaluate(el=>{
    const list=el.querySelector('[role="tabpanel"]');
    return list.scrollHeight>list.clientHeight &&
      [...el.querySelectorAll("*")].filter(node=>node.scrollHeight>node.clientHeight+1&&
        ["auto","scroll"].includes(getComputedStyle(node).overflowY)).length===1;
  }));
  await rows.last().click();
  await detail.getByText("软件已移除",{exact:false}).waitFor();
  assert.equal(await detail.getByRole("button",{name:"查看软件"}).count(),0);
  assert.equal(await detail.getByText("AI 摘要").count(),0);
  checks.push("长列表单一滚动区，可打开末条，软件已移除时保留记录并隐藏无效操作");
  return {status:"passed",checks};
}
