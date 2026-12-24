import assert from "node:assert/strict";
import {join} from "node:path";

const shift=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
const button=(root,name)=>root.getByRole("button",{name,exact:true});
export async function exerciseAgenda({main,context,api,invoke,run,helper,pid,report,output,until}) {
  const widget=await until("desktop workbench",()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget")));
  await widget.locator('.dw-card[data-kind="clock"]').first().waitFor();
  const snapshot=()=>invoke(widget,"desktop_workbench_request",{operation:"snapshot"});
  const day=()=>api("GET","proactive/day");
  let view=await day();
  const initial=await snapshot();
  assert.equal(initial.agenda,undefined);
  const titles=["工程实践 · 答辩 PPT 制作","工程实践 · 过程检查记录表","考机器学习","课程答辩","整理实习周报","复核课程报告","完成图表说明","原型交付","选课"];
  for(const [i,title] of titles.entries()){
    view=await api("POST","proactive/day",{action:"deadline",title,revision:view.revision,deadline:shift(view.date,[1,2,4,6,9,11,13,16,18][i])});
  }
  assert.equal(view.agenda.length,0);
  assert.equal((await snapshot()).agenda,undefined);
  if(process.argv.includes("--scenes")){
    for(const [title,deadline] of [["整理寒假资料",shift(view.date,20)],["下午或晚上 · 自检工程实践，并完成所有任务",view.date]]){
      view=await api("POST","proactive/day",{action:"deadline",title,revision:view.revision,deadline});
    }
    assert.equal(view.plan.upcoming.length,11);
    assert.equal(view.agenda.length,0);
    await invoke(widget,"show_main_from_desktop_pet",{panel:"widgets"});
    const settings=main.getByRole("dialog",{name:"Windows 桌面美化"});
    const {exerciseScenes}=await import("./native-scenes.mjs");
    return exerciseScenes({main,widget,settings,snapshot,view,output,report,until,day,run,helper,pid});
  }
  const item=view.plan.upcoming[0];
  const later=view.plan.upcoming[8];
  view=await api("POST","proactive/day",{action:"reschedule",id:later.id,revision:view.revision,
    minutes:35,planned:shift(view.date,7),deadline:later.deadline,title:later.title});
  await invoke(widget,"show_main_from_desktop_pet",{panel:"widgets"});
  const settings=main.getByRole("dialog",{name:"Windows 桌面美化"});
  await button(settings,"添加待办清单").waitFor();
  if(process.argv.includes("--collections")){
    const {exerciseCollections}=await import("./native-collections.mjs");
    return exerciseCollections({widget,settings,snapshot,output,report,until,invoke});
  }
  if(process.argv.includes("--taskbar-calendar")){
    const toggle=settings.getByRole("switch",{name:"联动任务栏日历"});
    await until("calendar enabled",async()=>await toggle.getAttribute("aria-checked")==="true");
    await toggle.click();
    await until("calendar disabled",async()=>await invoke(main,"taskbar_calendar_preference")===false);
    await assert.rejects(invoke(widget,"taskbar_calendar_preference",{enabled:true}));
    await assert.rejects(invoke(main,"taskbar_calendar_read"));
    await assert.rejects(invoke(widget,"taskbar_calendar_action",{action:"open"}));
    await toggle.click();
    await until("calendar enabled again",async()=>await invoke(main,"taskbar_calendar_preference")===true);
    const linked=await api("GET","desktop/workbench/calendar");
    assert.equal(linked.scope,initial.scope);
    assert.equal(linked.agenda.upcoming.length,9);
    assert(!("chat" in linked.agenda.upcoming[0]));
    await toggle.scrollIntoViewIfNeeded();
    await toggle.locator("..").screenshot({path:join(output,"任务栏日历开关.png"),animations:"disabled"});
    report.steps.push("无需壁纸卡片也能读取当前档案的日历待办，日历开关与调用窗口限制已校验");
  }
  await settings.screenshot({path:join(output,"添加桌面待办.png"),animations:"disabled"});
  await button(settings,"添加待办清单").click();
  await button(settings,"移除待办组件").waitFor();
  const panel=widget.getByRole("region",{name:"桌面待办清单"});
  await panel.getByText(titles[0],{exact:true}).waitFor();
  const model=await snapshot();
  const onDesktop=model.layout.pages.flatMap(p=>p.cards).filter(c=>c.kind==="agenda");
  assert.equal(onDesktop.length,1);
  assert(!onDesktop[0].resource_id);
  assert(!JSON.stringify(model.layout).includes(titles[0]));
  assert.equal(model.agenda.upcoming.length,9);
  assert(!("chat" in model.agenda.upcoming[0]));
  assert.equal(await panel.locator(".dwa-row").count(),8);
  assert(!/分钟|今天做/.test(await panel.innerText()));
  if(process.argv.includes("--liquid")){
    const {verifyGlass}=await import("./desktop-glass.mjs");
    await verifyGlass({widget,panel,settings,invoke,main,output,report,until});
  }
  await panel.screenshot({path:join(output,"桌面截止清单.png"),animations:"disabled"});
  assert(await panel.evaluate(el=>el.clientWidth>=175 && el.scrollWidth<=el.clientWidth+1));
  const point=await panel.evaluate(el=>{const r=el.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];});
  const windowState=run(helper,"state",pid,JSON.stringify({agenda:point}));
  assert(windowState.visible && windowState.child && windowState.hits.agenda);
  report.steps.push("桌面组件手动添加，WorkerW 命中卡片区域，读取同档案待办，布局未写入标题");
  const mutation={scope:initial.scope,revision:model.agenda.revision,date:view.date,id:item.id,action:"finish"};
  await assert.rejects(api("POST","desktop/workbench/agenda",{...mutation,scope:"wrong"}),/409/);
  await assert.rejects(api("POST","desktop/workbench/agenda",{...mutation,action:"today"}),/400/);
  await main.keyboard.press("Escape");
  await settings.waitFor({state:"hidden"});
  await panel.locator(".dwa-link").first().click();
  await main.waitForURL("**/today?item="+item.id);
  await main.waitForFunction(id=>document.activeElement?.dataset.planId===id,item.id);
  await button(panel,"确认完成 "+item.title).click();
  await until("desktop finish",async()=>(await day()).plan.items.some(t=>t.id===item.id&&t.completed));
  await main.locator('.td-row[data-done="true"]').filter({hasText:item.title}).waitFor();
  await assert.rejects(api("POST","desktop/workbench/agenda",{...mutation,id:view.plan.upcoming[1].id}),/400/);
  report.atSecondClick=await panel.locator(".dwa-tabs").innerText();
  assert.match(report.atSecondClick,/截止 7/);
  await button(panel,"后续 1").click();
  await button(panel,"今天做 "+later.title).click();
  await until("moved to today",async()=>(await day()).plan.items.some(t=>t.id===later.id&&t.minutes===35)).catch(async e=>{
    report.failedMove={model:(await snapshot()).agenda,display:await panel.innerText()};
    throw e;
  });
  await panel.getByText(/35 分钟/).waitFor();
  await widget.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.match(await panel.innerText(),/35 分钟/);
  await panel.screenshot({path:join(output,"桌面今日计划.png"),animations:"disabled"});
  await button(main,"确认完成 "+later.title).click();
  await button(panel,"今天 0").waitFor();
  report.steps.push("从桌面定位事项、完成并在主窗口回显，后续提前到今天，主窗口完成后更新，拒绝过期和跨档案操作");
  await invoke(widget,"show_main_from_desktop_pet",{panel:"widgets"});
  await button(settings,"移除待办组件").click();
  await panel.waitFor({state:"detached"});
  assert.equal((await snapshot()).agenda,undefined);
  assert.equal((await day()).plan.upcoming.length,7);
  await assert.rejects(api("POST","desktop/workbench/agenda",{...mutation,revision:(await day()).revision}),/404/);
  report.steps.push("移除桌面卡片保留全部计划，停止投影和操作");
  await invoke(widget,"stage_surface",{action:"open"});
  const stage=await until("stage",()=>context.pages().find(p=>p.url().includes("/floating/desktop-stage")));
  const live=stage.getByRole("complementary",{name:"Windows 台前调度"});
  await live.waitFor();
  assert.equal(await button(live,"固定台前调度").getAttribute("aria-pressed"),"true");
  if(process.argv.includes("--liquid")){
    assert.equal(await live.getAttribute("data-material"),"liquid");
    await live.screenshot({path:join(output,"台前调度.png"),animations:"disabled"});
  }
  report.stage={};
  for(const mode of ["pinned","folded"]){
    if(mode==="folded"){
      await button(live,"收起到桌面边缘").click();
      await button(stage,"展开 Windows 台前调度").waitFor();
    }
    const result=run(helper,"stage-fullscreen",pid);
    report.stage[mode]=result;
    assert.equal(result.length,6);
    assert(result.every(r=>r.visible!==r.fullscreen && !r.stageFocused && r.transitionMs!==null));
    assert(result.every(r=>mode==="folded"?r.panelWidth<60:r.panelWidth>90));
    if(mode==="pinned")assert.equal(await button(live,"固定台前调度").getAttribute("aria-pressed"),"true");
    else await button(stage,"展开 Windows 台前调度").waitFor();
  }
  report.steps.push("两类原生测试窗口连续切换普通和全屏，台前调度的面板与窄边都隐藏和恢复");
}
