// A real SysListView32, in its own process on a disposable Win32 desktop.
// The fixture has no Explorer COM server, so the icon catalog is exercised
// separately by the full React fixture. Here we verify the actual region lease.
import assert from "node:assert/strict";
import {once} from "node:events";
export async function exerciseIconLayer({main,context,app,invoke,handles,run,helper,until,report}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const widget=await until("private widget",()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget")));
  await widget.locator(".dw-workbench").waitFor();
  assert.equal(await widget.locator(".dw-selector").count(),0);
  const inspect=()=>run(helper,"fixture-icon-region",handles.worker,...handles.iconGlyphCenter);
  const before=report.before=inspect();
  assert(!before.owner&&!before.clipped&&before.count===1);
  const view=await widget.evaluate(()=>({viewportWidth:innerWidth,viewportHeight:innerHeight}));
  const project=managedIcons=>invoke(widget,"desktop_workbench_regions",{...view,
    regions:[{x:20,y:15,width:80,height:80}],managedIcons,privatePage:false,
    wheelPages:false,menuOpen:false,wheelIcons:false,nativeIconDrag:false,launchGrids:[]});
  await assert.rejects(invoke(main,"desktop_workbench_regions",{...view,regions:[],managedIcons:true}));
  await project(true);
  await project(true);
  const covered=report.themed=inspect();
  assert(covered.owner&&covered.clipped&&covered.count===1);
  const bg=run(helper,"page-layer");
  assert(!bg.layer&&bg.iconListVisible);
  const mask=run(helper,"state",app.pid,JSON.stringify({tile:[50,50],blank:[150,180]}));
  assert(mask.hits.tile&&!mask.hits.blank);
  await project(false);
  assert.deepEqual(inspect(),before);
  report.toggleRestored=true;
  await project(true);
  await invoke(widget,"desktop_workbench_regions",{...view,regions:[],managedIcons:true,inputReady:true,privatePage:false});
  assert.deepEqual(inspect(),before,"an empty layout must release the Explorer icon list");
  report.emptyRestored=true;
  const intentional={...view,regions:[],managedIcons:true,blankPage:true,privatePage:false};
  await invoke(widget,"desktop_workbench_regions",{...intentional,inputReady:false});
  assert.deepEqual(inspect(),before);
  await invoke(widget,"desktop_workbench_regions",{...intentional,inputReady:true});
  assert(inspect().owner&&inspect().clipped&&inspect().count===1);
  await project(false);
  assert.deepEqual(inspect(),before);
  report.intentionalBlank=true;
  report.steps.push("明确选择空白页并就绪后才收起 Windows 图标，启动时与旧空页保留系统图标。");
  await project(true);
  assert(inspect().clipped);
  await invoke(main,"desktop_widget_set",{open:false});
  await until("normal close",()=>!inspect().owner);
  assert.deepEqual(inspect(),before);
  report.closeRestored=true;
  assert(run(helper,"fixture-orphan-icons",handles.worker).orphan);
  const stale=inspect();
  assert(stale.owner&&stale.clipped&&stale.count===1);
  await invoke(main,"desktop_widget_set",{open:true});
  const next=await until("reopened widget",()=>context.pages().find(p=>!p.isClosed()&&p.url().includes("/floating/desktop-widget")));
  await next.locator(".dw-workbench").waitFor();
  await until("stale Explorer region repaired on startup",()=>!inspect().owner);
  assert.deepEqual(inspect(),before);
  report.orphanRestored=true;
  report.steps.push("模拟桌面组件与恢复进程同时退出。再次打开后清除了旧标记，系统图标数量和显示区域恢复。空布局不会继续隐藏图标。");
  assert.equal(await next.locator(".dw-selector").count(),0);
  await invoke(next,"desktop_workbench_regions",{...view,regions:[{x:20,y:15,width:80,height:80}],managedIcons:true,privatePage:false});
  assert(inspect().clipped);
  const exit=once(app,"exit");app.kill();await exit;
  await until("unexpected exit restores list",()=>!inspect().owner);
  assert.deepEqual(inspect(),before);
  report.exitRestored=true;
  report.steps.push("私有桌面跨进程核对图标裁切与原始项目数，未创建整屏背景。取消、正常关闭、强制结束测试进程后均恢复原始区域。");
}
