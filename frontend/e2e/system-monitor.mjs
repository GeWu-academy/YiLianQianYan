import assert from "node:assert/strict";
import {join} from "node:path";

export async function runDashboard({page,frontendPort,evidenceDir}){
  const url="http://127.0.0.1:"+frontendPort+"/system";
  const checks=[],samples=[];
  const click=async name=>page.getByRole("button",{name,exact:true}).click();
  const snap=(name,area=page)=>area.screenshot({path:join(evidenceDir,name+".png"),animations:"disabled"});
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(45000);
  await page.setViewportSize({width:1386,height:790});
  await page.emulateMedia({colorScheme:"light"});
  await page.addInitScript(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
  let requests=0;
  const responses=[];
  page.on("request",r=>{if(r.url().endsWith("/api/system/pulse"))requests++;});
  page.on("response",async r=>{
    if(r.url().endsWith("/api/system/pulse")&&r.ok()){
      const result=await r.json().catch(()=>null);
      if(result){samples.push(result.sample);responses.push(result);}
    }
  });
  await page.goto(url,{waitUntil:"domcontentloaded"});
  const chart=page.getByRole("slider",{name:"查看采样值"});
  await chart.waitFor();
  await page.locator(".md-volume").first().waitFor();
  await page.locator(".md-quiet").waitFor();
  await page.waitForFunction(()=>document.querySelectorAll(".md-tick").length>=4);
  assert(samples.length>=4);
  assert(responses.every(r=>typeof r.memory_pressure==="boolean" && Number.isInteger(r.active_tasks) && r.active_tasks>=0));
  assert.equal(await page.locator(".md-work strong").innerText(),String(responses.at(-1).active_tasks));
  assert(samples.every(s=>!("hostname" in s)&&!("messages" in s)&&!("processes" in s)));
  assert(samples.every(s=>s.cpu_pct>=0&&s.cpu_pct<=100&&s.memory_pct>=0&&s.memory_pct<=100&&s.per_core.length));
  await snap("system-live");
  console.log("real",samples.map(s=>[s.cpu_pct.toFixed(1),s.memory_pct.toFixed(1)]));
  await click("暂停采样");
  const paused=requests;
  await page.waitForTimeout(2350);
  assert.equal(requests,paused);
  await chart.focus();await chart.press("Home");
  const first=await chart.getAttribute("aria-valuetext");
  await chart.press("End");assert.notEqual(first,await chart.getAttribute("aria-valuetext"));
  await click("5 分钟");
  await page.locator(".md-legend button").first().click();
  await page.locator(".md-legend button").first().click();
  await click("继续采样");
  await page.waitForResponse("**/api/system/pulse");
  checks.push("实际 CPU 与内存连续采样、暂停恢复、键盘查看、切换时间窗口");
  await click("设备详情");
  const device=page.getByRole("dialog",{name:"设备资源与运行详情"});
  await device.getByText("本机信息").waitFor();
  await page.keyboard.press("Escape");await device.waitFor({state:"hidden"});
  await click("审批入口");await page.getByRole("dialog",{name:"待审批操作"}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByText("监控工具箱",{exact:false}).first().click();
  await page.getByRole("combobox",{name:"监控布局模式"}).waitFor();
  await page.getByText("监控工具箱",{exact:false}).first().click();
  checks.push("设备详情、审批弹窗、原工具箱仍可访问");

  // Usage values below are synthetic. CPU, memory and volumes remain real.
  const headers={"access-control-allow-origin":"*"};
  await page.route("**/api/llm/usage?*",route=>{
    const params=new URL(route.request().url()).searchParams;
    const start=Number(params.get("from")),count=Math.round((Number(params.get("to"))-start)/86400000);
    const days=Array.from({length:count},(_,i)=>{
      const date=new Date(start+i*86400000+Number(params.get("timezone_offset_minutes"))*60000).toISOString().slice(0,10);
      const total_tokens=[26300,42100,16700,53900,35000,60400,29200][i%7];
      const prompt_tokens=Math.round(total_tokens*(0.48+i%4*0.10));
      return {date,total_tokens,prompt_tokens,completion_tokens:total_tokens-prompt_tokens};
    });
    const sum=k=>days.reduce((n,d)=>n+d[k],0);
    const total_tokens=sum("total_tokens"),prompt_tokens=sum("prompt_tokens"),completion_tokens=total_tokens-prompt_tokens;
    const models=["Aurora","Orchid","Mica"].map((model,i)=>{
      const share=[.5,.3,.2][i];
      return {model,model_id:model,provider:"演示数据",known_usage_count:[33,18,9][i],unknown_usage_count:0,failed_attempt_count:0,
        total_tokens:Math.round(total_tokens*share),prompt_tokens:Math.round(prompt_tokens*share),completion_tokens:Math.round(completion_tokens*share)};
    });
    return route.fulfill({headers,json:{days,models,total_tokens,prompt_tokens,completion_tokens,known_usage_count:60,unknown_usage_count:0,failed_attempt_count:0,pending_attempt_count:0}});
  });
  await click("刷新用量");await page.locator(".md-donut").waitFor();
  await page.locator(".md-scroll").evaluate(el=>el.scrollTop=0);
  await page.mouse.move(5,5);
  await page.waitForTimeout(850);
  await snap("system-example");
  await page.setViewportSize({width:1440,height:1080});
  await page.waitForTimeout(600);
  await snap("dashboard-light");
  if(process.argv.includes("--record-monitor")){
    const {captureDashboard}=await import("./monitor-record.mjs");
    await captureDashboard({page,chart,click,evidenceDir});
    await snap("dashboard-full");
  }
  await page.setViewportSize({width:1386,height:790});
  await snap("model-example",page.locator(".md-usage"));
  await page.locator(".md-bar-grid button").nth(2).focus();
  assert.match(await page.locator(".md-bars .md-legend").innerText(),/16,700/);
  await click("近 30 天");
  await page.waitForFunction(()=>document.querySelectorAll(".md-bar-grid button").length===30);
  await click("筛选");
  await page.getByLabel("用量开始日期").fill("2040-12-31");
  await page.getByText("请选择有效的起止日期。").first().waitFor();
  await click("近 7 天");
  await page.locator(".md-donut").waitFor();
  await click("筛选");
  await page.getByText("按模型查看明细").click();
  await page.getByRole("cell",{name:/Aurora/}).waitFor();
  await page.getByText("按模型查看明细").click();
  checks.push("模拟七日与三十日用量、输入输出、日期检查和分模型明细");
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  await page.waitForFunction(()=>document.documentElement.dataset.colorScheme==="dark");
  for(const [width,height] of [[1386,790],[960,640],[800,600],[640,480],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.locator(".md-scroll").evaluate(el=>el.scrollTop=0);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const overflow=await page.evaluate(()=>[...document.querySelectorAll(".md-scroll,.md-grid,.md-panel,.md-titlebar")].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.clientWidth,n.scrollWidth]));
    await snap("dark-"+width);
    assert.deepEqual(overflow,[],width+" overflow "+JSON.stringify(overflow));
  }
  await snap("phone-usage",page.locator(".md-usage"));
  await page.setViewportSize({width:960,height:640});
  const big=await page.addStyleTag({content:":root {font-size:20px!important; --font-size-body:22px!important; --font-size-control:18px!important; --font-size-meta:16px!important;}"});
  assert(await page.locator(".md-grid").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await big.evaluate(node=>node.remove());
  checks.push("五种窗口、深色模式与减少动态效果");
  await page.setViewportSize({width:1386,height:790});
  await page.route("**/api/system/pulse",route=>route.fulfill({headers,body:"null",contentType:"application/json"}),{times:1});
  await page.getByText(/采样连接中断/).first().waitFor();
  assert(await chart.isVisible());
  await page.locator(".md-alert button").first().click();
  await page.getByText(/采样连接中断/).first().waitFor({state:"hidden"});
  await chart.waitFor();
  checks.push("暂时无采样时保留图表，重试后恢复");
  await page.goto(url+"?card=approvals",{waitUntil:"domcontentloaded"});
  await page.getByRole("dialog",{name:"待审批操作"}).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForURL(url);
  checks.push("审批深链接和退出");
  return {status:"passed",checks};
}
