import assert from "node:assert/strict";
import { join } from "node:path";
import { checkSoftwareRegistration } from "./desktop-software-registration.mjs";

const item = (menu, name) => menu.getByRole("menuitem", {name, exact:true});
const menu = (widget, name) => widget.getByRole("menu", {name, exact:true});
const options = parent => parent.getByRole("menuitem").evaluateAll(nodes =>
  nodes.map(node => node.getAttribute("aria-label") || node.innerText.trim()));

export const activePage = widget => widget.locator(".dw-scroll[data-page]").getAttribute("data-page");

export async function checkMode(widget, edit) {
  const mode = edit ? "edit" : "simple";
  const root = widget.locator(`.dw-workbench[data-mode="${mode}"][data-editing="${edit}"]`);
  await root.waitFor();
  const controls = await root.evaluate(el => {
    const count = selector => el.querySelectorAll(selector).length;
    return {mode:el.dataset.mode, rail:count(".dw-page-rail"), toolbar:count(".dw-finish"),
      handles:count(".dw-resize-corner"), addSlots:count(".dw-slot-add")};
  });
  assert.equal(controls.rail, Number(edit));
  assert.equal(controls.toolbar, Number(edit));
  if (!edit) {
    assert.equal(controls.handles, 0);
    assert.equal(controls.addSlots, 0);
  }
  return controls;
}

export async function openDesktopMenu(widget, point = { x:230, y:160 }) {
  await widget.locator(".dw-workbench").evaluate((board, at) =>
    board.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles:true, cancelable:true, button:2, clientX:at.x, clientY:at.y,
    })),point);
  const popup = menu(widget,"桌面操作");
  await popup.waitFor();
  return popup;
}

export async function enterEdit(widget) {
  await item(await openDesktopMenu(widget), "编辑模式").click();
  await checkMode(widget,true);
}

export async function saveToSimple(widget) {
  await item(await openDesktopMenu(widget), "精简模式").click();
  await checkMode(widget,false);
}

export async function simpleManagement(widget, name) {
  await item(await openDesktopMenu(widget), "桌面管理").click();
  const panel = menu(widget,"桌面管理");
  await panel.waitFor();
  assert.deepEqual(await options(panel),["管理台","软件挂载","整理桌面图标","桌面偏好","打开主窗口","隐藏卡片看壁纸","关闭桌面工作台"]);
  await item(panel,name).click();
}

export async function exerciseDesktopPreferences(widget,report,output) {
  const dialog=widget.getByRole("dialog",{name:"桌面偏好",exact:true});
  await simpleManagement(widget,"桌面偏好");
  await dialog.waitFor();
  const awake=dialog.getByRole("switch",{name:"保持屏幕常亮",exact:true});
  const previous=dialog.getByRole("switch",{name:"返回主页时关闭上一个工作窗口",exact:true});
  const arrange=dialog.getByRole("switch",{name:"自动排列 Windows 桌面图标",exact:true});
  const values=async()=>({awake:await awake.isChecked(),close:await previous.isChecked(),auto:await arrange.isChecked()});
  const before=await values();
  await dialog.screenshot({path:join(output,"桌面偏好.png"),omitBackground:true,animations:"disabled"});
  await widget.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await checkMode(widget,false);
  await simpleManagement(widget,"桌面偏好");
  await dialog.waitFor();
  assert.deepEqual(await values(),before);
  await dialog.getByRole("button",{name:"关闭桌面偏好",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  report.preferences={...before,unchanged:true,dismissal:["Escape","close"]};
}

export async function exerciseIconMenu({widget,report,snapshot,until,output}, target, kind) {
  const baseline=await snapshot();
  const popup=menu(widget,"图标操作");
  const settings=widget.getByRole("dialog",{name:"编辑图标",exact:true});
  await checkMode(widget,false);
  await target.click({button:"right"});
  await popup.waitFor();
  assert.deepEqual(await options(popup),["打开","打开所在位置","编辑图标","从桌面移除","属性","显示更多选项"]);
  if(kind==="loose") await popup.screenshot({path:join(output,"图标操作.png"),omitBackground:true,animations:"disabled"});
  await item(popup,"编辑图标").click();
  await checkMode(widget,true);
  await settings.waitFor();
  await settings.getByLabel("显示名称",{exact:true}).fill("独立图标");
  await settings.getByRole("button",{name:"雾面玻璃",exact:true}).click();
  await settings.screenshot({path:join(output,"图标编辑-"+kind+".png"),animations:"disabled"});
  await widget.keyboard.press("Escape");
  await settings.waitFor({state:"hidden"});
  const editTarget=kind==="loose"?widget.locator('[data-card="qa-saved-app"] .dw-drag-surface'):target;
  if(kind==="loose") assert.equal(await widget.locator('[data-card="qa-saved-app"] :is(.dw-card-bottom,.dw-resize-corner)').count(),0);
  await editTarget.click();
  await settings.waitFor();
  assert.equal(await settings.getByLabel("显示名称",{exact:true}).inputValue(),"");
  await settings.getByLabel("显示名称",{exact:true}).fill("单击编辑");
  await settings.getByRole("button",{name:"应用",exact:true}).click();
  await widget.locator('[data-icon-name="单击编辑"]').first().waitFor();
  await widget.getByRole("button",{name:"取消",exact:true}).click();
  await widget.getByRole("button",{name:"放弃修改",exact:true}).click();
  await checkMode(widget,false);
  assert.equal((await snapshot()).revision,baseline.revision);
  await target.click({button:"right"});
  await item(popup,"从桌面移除").click();
  await target.waitFor({state:"detached"});
  const undo=widget.locator(".dw-removed").getByRole("button",{name:"撤销",exact:true});
  await undo.waitFor();
  const removed=await snapshot();
  assert.equal(removed.revision,baseline.revision+1);
  await undo.click();
  const restored=await until("the desktop shortcut is restored in the layout",async()=>{
    const current=await snapshot();
    return current.revision>removed.revision && current;
  });
  await target.waitFor();
  assert.deepEqual(restored.layout,baseline.layout);
  await checkMode(widget,false);
  report.iconMenus??={};
  report.iconMenus[kind]={removed:removed.revision,restored:restored.revision,layoutRestored:true};
}

/** Inspect an empty temporary profile without choosing an executable or starting a process. */
export async function exerciseSoftwareEntry({widget,main,app,run,desktop,owner,until,report,output}) {
  await checkMode(widget,false);
  await simpleManagement(widget,"软件挂载");
  const windowState = () => run(desktop,app.pid).windows.find(w=>w.hwnd===owner.hwnd);
  await until("software entry opens the original manager HWND",()=>{
    const state=windowState();
    return state?.visible && !state.minimized;
  });
  await main.waitForURL("**/software");
  report.softwareEntry={path:new URL(main.url()).pathname,hwnd:owner.hwnd};
  await checkSoftwareRegistration(main,output,report.softwareEntry);
  assert.equal(new URL(main.url()).pathname,"/software");
  assert.ok(windowState()?.visible);
  run(desktop,app.pid,"minimize",owner.hwnd);
  await until("minimizing the private manager reveals the desktop",()=>{
    const state=windowState();
    return state && (state.minimized || !state.visible);
  });
}

export async function selectSimplePage(widget, name) {
  await checkMode(widget,false);
  const root = await openDesktopMenu(widget);
  await item(root,"切换页面").click();
  const panel = menu(widget,"切换页面");
  const target = panel.getByRole("menuitemradio",{name,exact:true});
  await target.waitFor();
  assert.equal(await panel.getByRole("menuitemradio",{checked:true}).count(),1);
  if (await target.getAttribute("aria-checked") === "true") await widget.keyboard.press("Tab");
  else await target.click();
  await root.waitFor({state:"detached"});
  await checkMode(widget,false);
}

export async function pageOptions(widget) {
  await widget.locator('.dw-page-rail [aria-current="page"]').click({button:"right"});
  const panel = menu(widget,"页面操作");
  await panel.waitFor();
  assert.deepEqual(await options(panel),["新建一页","页面设置","删除此页"]);
  return panel;
}

export async function exerciseModeSwitches({ widget, run, helper, app, board, until, output, report }) {
  const modes = report.modes = { startup:await checkMode(widget,false) };
  const root = menu(widget,"桌面操作");
  const clock = widget.locator("[data-card=clock]");
  const initialPage = await activePage(widget);
  await clock.click({button:"right"});
  await root.waitFor();
  assert.equal(await widget.getByRole("dialog",{name:"组件设置"}).count(),0);
  await item(root,"编辑模式").click();
  modes.edit = await checkMode(widget,true);
  await widget.screenshot({path:join(output,"编辑模式.png"),omitBackground:true,animations:"disabled"});
  const centers = await widget.evaluate(() => {
    function middle(selector) {
      const rect=document.querySelector(selector).getBoundingClientRect();
      return [rect.x + rect.width / 2,rect.y + rect.height / 2];
    }
    return {rail:middle(".dw-page-rail"), toolbar:middle(".dw-finish")};
  });
  const native = expected => until("edit controls route clicks to "+expected, () => {
    const state = run(helper,"state",app.pid,JSON.stringify(centers),board.hwnd);
    const {rail,toolbar}=state.recipients;
    return rail === expected && toolbar === expected && {rail,toolbar};
  });
  modes.editRecipients = await native("component");
  const dots = await pageOptions(widget);
  assert.equal(await item(dots,"删除此页").isDisabled(),true);
  await dots.screenshot({path:join(output,"页面操作.png"),omitBackground:true,animations:"disabled"});
  await widget.keyboard.press("Escape");
  await dots.waitFor({state:"detached"});
  await checkMode(widget,true);
  await openDesktopMenu(widget);
  modes.editMenu = await options(root);
  assert.deepEqual(modes.editMenu,["精简模式","添加组件","Windows 桌面","桌面管理"]);
  await root.screenshot({path:join(output,"编辑右键.png"),omitBackground:true,animations:"disabled"});
  await item(root,"精简模式").click();
  await checkMode(widget,false);
  modes.simpleRecipients = await native("icon-view");
  assert.equal(await activePage(widget),initialPage);
  await clock.click({button:"middle"});
  await checkMode(widget,true);
  await widget.keyboard.press("Escape");
  await checkMode(widget,false);
  modes.webviewMiddle = true;
}

export async function exerciseWallpaperModes({widget, run, helper, app, board, until, point, snapshot, report}) {
  const current = await activePage(widget);
  const before = await snapshot();
  const at = [point.width*.65,point.height*.55];
  const middle = kind => run(helper,"page-middle-"+kind,app.pid,...at);
  const receiver = expected => until("middle-click at the same blank point reaches " + expected, () => {
    const result = run(helper,"state",app.pid,JSON.stringify({blank:at}),board.hwnd);
    return result.recipients.blank === expected && expected;
  });
  await widget.evaluate(() => {
    const changes = [];
    const observer = new MutationObserver(records => {
      for (const record of records) changes.push(record.target.dataset.mode);
    });
    observer.observe(document.querySelector(".dw-workbench"), {attributeFilter:["data-mode"]});
    window.__readModes = () => {
      observer.disconnect();
      delete window.__readModes;
      return changes;
    };
  });
  const events = {};
  try {
    events.before = await receiver("page-wallpaper");
    events.drag = middle("drag");
    events.enter = middle("click");
    await checkMode(widget,true);
    events.exit = await receiver("component");
    await widget.mouse.click(...at,{button:"middle"});
    await checkMode(widget,false);
    events.after = await receiver("page-wallpaper");
  } finally {
    events.transitions = await widget.evaluate(() => window.__readModes());
    report.modes.nativeMiddle = events;
  }
  assert.deepEqual(events.transitions,["edit","simple"],"dragging the middle button never toggles modes");
  assert.equal(await activePage(widget),current);
  const after = await snapshot();
  assert.deepEqual(after.layout, before.layout, "clean mode switches preserve the saved layout");
  assert.equal(after.revision,before.revision,"clean switches must not write a layout revision");
  events.unchangedRevision = after.revision;
  events.selectionPreserved = true;
}
