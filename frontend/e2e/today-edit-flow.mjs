import assert from "node:assert/strict";

const button=(root,name)=>root.getByRole("button",{name,exact:true});
const dialog=(root,name)=>root.getByRole("dialog",{name,exact:true});

// Only run in the release runner's disposable profile. All user actions use
// WebView controls. The real day endpoint seeds and verifies persisted state.
export async function exerciseTodayEdit({main,invoke,port,report,until}){
  const token=await invoke(main,"get_control_session_token");
  const day=async body=>{
    const response=await fetch("http://127.0.0.1:"+port+"/api/proactive/day",{
      method:body?"POST":"GET",headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body?JSON.stringify(body):undefined,
    });
    assert(response.ok,"读取或更新今日计划失败 "+response.status);
    return response.json();
  };
  const initial=await day();
  assert.equal(initial.plan.items.length,0,"需要空白的临时测试档案");
  // Leave usable time after normal hours, even for a late-night release run.
  const settings=await day({action:"settings",revision:initial.revision,
    preferences:{...initial.preferences,greeting:false,start:0,lunch:1,resume:1,end:1440}});
  const original="校对讲稿",added="核对图例",edited="核对图例和注释";
  const seeded=await day({action:"save",revision:settings.revision,title:original,minutes:1});
  const base=seeded.agenda[0];
  assert(base?.start!=null);
  const stable=view=>assert.deepEqual(view.agenda.find(t=>t.id===base.id),base);
  const check=report.todayEdit={originalSlot:[base.start,base.end]};
  await main.evaluate(()=>{
    sessionStorage.setItem("yilian.setup.deferred","true");
    history.pushState(null,"","/today?view=agenda");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await button(main,"编辑 "+original).waitFor();
  await button(main,"添加安排").click();
  const add=dialog(main,"添加安排");
  await add.getByLabel("要做什么").fill(added);
  await add.getByLabel("预计用时").fill("1");
  await add.getByLabel("今天优先完成").check();
  const impact=add.locator(".td-impact-row").filter({hasText:original});
  await impact.waitFor();
  check.proposedChange=await impact.innerText();
  assert.match(check.proposedChange,/→/);
  const previewed=await day();
  assert.equal(previewed.revision,seeded.revision);
  assert.deepEqual(previewed.plan,seeded.plan);
  stable(previewed);
  const preserve=async editor=>{
    await editor.getByLabel("允许自动调整其他可移动事项").uncheck();
    await editor.getByText("其他事项的时间保持不变",{exact:true}).waitFor();
    assert.equal(await editor.locator(".td-impact-row").count(),0);
    await button(editor,"保存安排").click();
    await editor.waitFor({state:"hidden"});
  };
  await preserve(add);
  const saved=await day();
  stable(saved);
  const id=saved.plan.items.find(t=>t.title===added)?.id;
  assert(id);
  report.steps.push("添加优先事项前显示受影响的安排，试排不写入。取消自动调整后保存，原时段不变。");

  await button(main,"编辑 "+added).click();
  const editor=dialog(main,"调整安排");
  assert.equal(await editor.getByLabel("要做什么").inputValue(),added);
  await editor.getByLabel("要做什么").fill(edited);
  await preserve(editor);
  const renamed=await day();
  assert.equal(renamed.plan.items.find(t=>t.id===id)?.title,edited);
  stable(renamed);
  const remove=button(main,"移除 "+edited);
  const confirm=dialog(main,"移除这项安排？");
  await remove.click();
  await confirm.getByText(edited,{exact:false}).waitFor();
  await button(confirm,"取消").click();
  await confirm.waitFor({state:"hidden"});
  assert.equal((await day()).revision,renamed.revision);
  await remove.click();
  await button(confirm,"确认移除").click();
  await confirm.waitFor({state:"hidden"});
  await remove.waitFor({state:"detached"});
  const removed=await day();
  assert(!removed.plan.items.some(t=>t.id===id));
  stable(removed);
  await button(main,"撤销").click();
  await until("撤销后恢复已编辑的安排",()=>remove.isVisible());
  const restored=await day();
  assert.deepEqual(restored.plan,renamed.plan);
  assert.deepEqual(restored.agenda,renamed.agenda);
  const tomorrow=new Date(Date.parse(restored.date+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const deadline="提交答辩材料";
  await button(main,"添加安排").click();
  await add.getByLabel("仅记截止日",{exact:false}).check();
  await add.getByLabel("要做什么").fill(deadline);
  await add.getByLabel("截止日",{exact:true}).fill(tomorrow);
  await button(add,"保存安排").click();
  const due=main.getByRole("region",{name:"截止待办"});
  await due.getByText("明天到期",{exact:true}).waitFor();
  assert.equal((await day()).plan.upcoming.find(item=>item.title===deadline)?.minutes,0);
  await button(due,"编辑 "+deadline).click();
  assert(await editor.getByLabel("仅记截止日",{exact:false}).isChecked());
  await button(editor,"取消").click();
  await button(due,"移除 "+deadline).click();
  await button(confirm,"取消").click();
  assert((await day()).plan.upcoming.some(item=>item.title===deadline));
  await button(due,"移除 "+deadline).click();
  await button(confirm,"确认移除").click();
  await due.waitFor({state:"detached"});
  assert(!(await day()).plan.upcoming.some(item=>item.title===deadline));
  report.steps.push("截止待办显示明天到期，不分配时段。行内可编辑和移除，取消保留，确认后才删除。");
  check.revisions=[seeded,previewed,saved,renamed,removed,restored].map(v=>v.revision);
  report.steps.push("从列表编辑并保存，取消移除不写入，确认移除后可撤销，恢复原有名称和所有时段。");
}
