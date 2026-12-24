import assert from "node:assert/strict";

// The OS selection is injected, while the agenda and changes come from the
// running Rust API and its temporary profile.
export async function checkTaskbarCalendar({page,front,api,snap,checks,start,shift}){
  const target=shift(start,3);
  const link=front+"/today?view=agenda&addDeadline="+target;
  await page.goto(link,{waitUntil:"domcontentloaded"});
  const dialog=page.getByRole("dialog",{name:"添加截止待办"});
  await dialog.waitFor();
  assert.equal(await dialog.getByLabel("截止日",{exact:true}).inputValue(),target);
  assert.equal(await dialog.getByLabel("预计用时").count(),0);
  await dialog.getByLabel("要做什么").fill("提交实验记录");
  await snap("calendar-new",dialog);
  await dialog.getByRole("button",{name:"保存待办"}).click();
  await page.getByText("提交实验记录",{exact:true}).waitFor();
  const read=()=>api("desktop/workbench/calendar");
  const model=await read();
  const item=model.agenda.upcoming.find(row=>row.title==="提交实验记录");
  assert(item.deadline===target&&item.deadline_only&&item.minutes===0&&!item.chat);
  assert(!JSON.stringify(model).includes("message_id"));
  const pane=await page.context().browser().newPage();
  pane.setDefaultTimeout(8000);
  const errors=[];
  pane.on("pageerror",e=>errors.push(String(e)));
  try{
    await pane.setViewportSize({width:324,height:352});
    await pane.exposeFunction("readCalendar",read);
    await pane.addInitScript(today=>{
      window.selection={month:today.slice(0,7),date:null};
      const callbacks=new Map();
      let seq=0;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
      window.__TAURI_INTERNALS__={
        metadata:{currentWindow:{label:"taskbar-calendar"},currentWebview:{label:"taskbar-calendar"}},
        transformCallback(fn){callbacks.set(++seq,fn);return seq;},
        unregisterCallback(id){callbacks.delete(id);},
        async invoke(cmd,args){
          if(cmd==="plugin:event|listen"){
            if(args.event==="taskbar-calendar:changed")window.fireCalendar=()=>callbacks.get(args.handler)?.({payload:true});
            return args.handler;
          }
          if(cmd==="taskbar_calendar_read")return {...await window.readCalendar(),selection:window.selection};
          if(cmd==="taskbar_calendar_action"){window.action=args;return;}
          return 0;
        }
      };
    },start);
    await pane.goto(front+"/floating/taskbar-calendar",{waitUntil:"domcontentloaded"});
    const row=pane.locator(".tc-item");
    await row.first().waitFor();
    await snap("calendar-upcoming",pane);
    const choose=async date=>pane.evaluate(date=>{window.selection={month:date.slice(0,7),date};window.fireCalendar();},date);
    await choose(target);
    await pane.getByText(item.title,{exact:true}).waitFor();
    assert.equal(await row.count(),3);
    assert.equal(await pane.getByRole("region",{name:"当天截止"}).locator(".tc-item").count(),2);
    assert.match(await pane.getByRole("region",{name:"当天安排"}).innerText(),/35 分钟/);
    assert(!/分钟|00:00/.test(await pane.getByRole("region",{name:"当天截止"}).innerText()));
    await snap("calendar-selected",pane);
    await row.filter({hasText:item.title}).click();
    await pane.waitForFunction(()=>window.action?.action==="open");
    assert.equal(await pane.evaluate(()=>window.action.id),item.id);
    await page.getByRole("button",{name:"确认完成 "+item.title,exact:true}).click();
    await page.locator('.td-row[data-done="true"]').filter({hasText:item.title}).waitFor();
    await pane.evaluate(()=>{const bus=new BroadcastChannel("yilian:plan-updates");bus.postMessage("changed");bus.close();});
    await pane.getByText(item.title,{exact:true}).waitFor({state:"detached"});
    assert.equal(await row.count(),2);
    for(const [width,height] of [[224,172],[260,245],[324,352],[380,430]]){
      await pane.setViewportSize({width,height});
      assert(await pane.locator(".tc-panel").evaluate(n=>n.scrollWidth<=n.clientWidth+1&&n.scrollHeight<=n.clientHeight+1));
    }
    const empty=shift(start,70);
    await choose(empty);
    await pane.getByText("这一天没有待办").waitFor();
    await pane.getByRole("button",{name:"添加待办"}).click();
    assert.equal(await pane.evaluate(()=>window.action.date),empty);
    await pane.getByRole("button",{name:"收起日历待办"}).click();
    assert.equal(await pane.evaluate(()=>window.action.action),"dismiss");
    assert.deepEqual(errors,[]);
    checks.push("模拟系统选日，真实档案预填日期、仅截止写入、同日多项、完成更新、空日与收起操作");
  }finally{await pane.close();}
}
