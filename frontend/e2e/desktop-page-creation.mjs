import assert from "node:assert/strict";
import { join } from "node:path";
import { exerciseEdgeTransfer } from "./desktop-edge-transfer.mjs";
import { exerciseViewportScroll } from "./desktop-scroll-checks.mjs";
import { measureDesktopMenu } from "./desktop-menu-timing.mjs";
import { exerciseBlankGridDrag, exerciseSimpleDrag, exerciseSimpleGridDrag, settleArtwork } from "./desktop-simple-drag.mjs";
import { activePage, checkMode, enterEdit, exerciseIconMenu, exerciseWallpaperModes, pageOptions, selectSimplePage } from "./desktop-mode-checks.mjs";
import { enablePersistentIconLabels, exerciseGridScale, exerciseMinimalIcon, exercisePageBackdrop, gridSize, railAction } from "./desktop-polish.mjs";

/** Exercise a real secondary-page HWND, the release WebView, and the temporary profile's SQLite layout. */
export async function exercisePageCreation({ widget, main, app, helper, run, until, invoke, output, report, board }) {
  const layerState = () => run(helper, "page-layer");
  const before = layerState();
  assert.equal(before.layer, null);
  assert.ok(before.iconListVisible && before.iconCount === 1);
  const rail = widget.getByRole("navigation", { name: "桌面分页" });
  const menu = widget.getByRole("menu", { name: "桌面操作" });
  const rootItem = name => menu.getByRole("menuitem", { name, exact: true });
  const createMenu = widget.getByRole("menu", {name:"添加组件",exact:true});
  const createItem = name => createMenu.getByRole("menuitem",{name,exact:true});
  const snapshot = () => invoke(widget, "desktop_workbench_request", { operation: "snapshot" });
  const firstPage = (await snapshot()).layout.pages[0];
  await enterEdit(widget);
  await (await pageOptions(widget)).getByRole("menuitem",{name:"新建一页",exact:true}).click();
  const editor = widget.getByRole("dialog");
  await editor.getByLabel("页面名称").fill("资料");
  await editor.getByRole("button", { name: "添加", exact: true }).click();
  await editor.waitFor({state:"hidden"});
  await widget.getByRole("button",{name:"完成",exact:true}).click();
  await checkMode(widget,false);
  const secondPage = (await snapshot()).layout.pages.find(p=>p.name==="资料");
  assert.ok(secondPage);
  const layer = await until("secondary page covers the private Explorer icon with a wallpaper window", async () => {
    const state = layerState();
    report.pageTransition = { state, board: board.hwnd, icons: board.iconView,
      page: await activePage(widget),
      privatePage: await widget.locator(".dw-workbench").getAttribute("data-desktop-private-page"),
      messages: await widget.locator('[role="alert"],[role="status"]').allTextContents() };
    const topDown = state.siblings;
    return state.visible && state.iconListVisible && state.iconCount === 1 &&
      topDown.indexOf(board.hwnd) >= 0 && topDown.indexOf(board.hwnd) < topDown.indexOf(state.layer) &&
      topDown.indexOf(state.layer) < topDown.indexOf(board.iconView) && state;
  });
  assert.equal(await widget.locator(".dw-card[data-card]").count(), 0);
  const point = await widget.evaluate(() => {
    const grid = document.querySelector(".dw-scroll > .dw-grid");
    const rect = grid.getBoundingClientRect(), style = getComputedStyle(grid);
    const pitchX = (rect.width + parseFloat(style.columnGap)) / Number(style.getPropertyValue("--dw-columns"));
    const pitchY = parseFloat(style.gridAutoRows) + parseFloat(style.rowGap);
    const x = Math.min(innerWidth - 20, rect.x + 2.25 * pitchX);
    const y = Math.min(innerHeight - 20, Math.max(20, rect.y + 3.25 * pitchY));
    return { x, y, col: Math.floor((x - rect.x) / pitchX), row: Math.floor((y - rect.y) / pitchY),
      width: innerWidth, height: innerHeight };
  });
  const wheelAt = (delta, mode) => run(helper,"page-wheel",app.pid,point.width*0.65,point.height*0.65,delta,mode);
  wheelAt(120,"plain");
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(await activePage(widget),secondPage.id);
  const nativeWheel = wheelAt(120,"ctrl");
  await until("Ctrl+wheel up on wallpaper selects the previous desktop", async () =>
    await activePage(widget)===firstPage.id);
  const cdp = await widget.context().newCDPSession(widget);
  try {
    const clock = await widget.locator("[data-card=clock]").boundingBox();
    await cdp.send("Input.dispatchMouseEvent",{type:"mouseWheel",modifiers:2,x:clock.x+clock.width/2,
      y:clock.y+clock.height/2,deltaX:0,deltaY:120});
    await until("Ctrl+wheel down over component selects the next desktop", async () =>
      await activePage(widget)===secondPage.id);
  } finally { await cdp.detach(); }
  report.pageWheel = {nativeWheel,from:"资料",previous:firstPage.name,next:"资料",ordinaryKeptPage:true};
  let returnedLayer = await until("the secondary native layer returns with the page",()=>{
    const state=layerState();return state.visible && state.iconCount===1 && state.layer;
  });
  const send = (x, y) => run(helper, "page-context-menu", app.pid, x, y);
  const timedPost = (x, y) => run(helper, "page-context-menu", app.pid, x, y,
    report.menuRoot.width / 2, report.menuRoot.height / 2);
  for (const hover of [false, true, false, true]) {
    report.menuTiming.native.push(await measureDesktopMenu(widget, { x:230, y:160, post:timedPost, hover }));
  }
  const rightClick = send(point.width - 9, point.height - 9);
  await menu.waitFor();
  report.modes.simplePages = await menu.getByRole("menuitem").evaluateAll(nodes =>
    nodes.map(el=>el.getAttribute("aria-label") || el.innerText.trim()));
  assert.deepEqual(report.modes.simplePages, ["编辑模式","台前调度","切换布局","添加组件","Windows 桌面","桌面管理"]);
  await rootItem("切换布局").click();
  const switcher = widget.getByRole("menu",{name:"切换布局",exact:true});
  await switcher.waitFor();
  assert.equal(await switcher.getByRole("menuitemradio",{name:"资料",exact:true}).getAttribute("aria-checked"),"true");
  assert.equal(await switcher.getByRole("menuitemradio",{name:firstPage.name,exact:true}).getAttribute("aria-checked"),"false");
  await switcher.screenshot({path:join(output,"切换页面.png"),omitBackground:true,animations:"disabled"});
  await widget.keyboard.press("ArrowLeft");
  await switcher.waitFor({state:"hidden"});
  await rootItem("编辑模式").click();
  await checkMode(widget,true);
  await widget.mouse.click(point.width-9,point.height-9,{button:"right"});
  await menu.waitFor();
  const bounds = await menu.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 &&
    bounds.x + bounds.width <= point.width && bounds.y + bounds.height <= point.height);
  await rootItem("添加组件").focus();
  await widget.keyboard.press("ArrowRight");
  await createMenu.waitFor();
  for (const name of ["小型格子","中型格子","大型格子","快捷栏","快捷方式", "收纳格", "时钟", "待确认任务", "继续对话", "空间"]) await createItem(name).waitFor();
  const childBounds=await createMenu.boundingBox();
  assert.ok(childBounds && childBounds.x>=0 && childBounds.y>=0 &&
    childBounds.x+childBounds.width<=point.width && childBounds.y+childBounds.height<=point.height);
  assert.ok(childBounds.x < bounds.x && childBounds.x+childBounds.width <= bounds.x+2, "submenu opens to the left at the right screen edge");
  await until("submenu owns its native region", () => {
    const probe = run(helper,"state",app.pid,JSON.stringify({submenu:[childBounds.x+12,childBounds.y+12]}),board.hwnd);
    return probe.hits.submenu;
  });
  run(helper,"page-wheel",app.pid,point.x,point.y,120,"ctrl");
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await rail.locator('[aria-current="page"]').getAttribute("aria-label"),"资料");
  assert.equal(await createMenu.isVisible(),true,"an open menu owns its wheel input");
  const left = Math.floor(Math.min(bounds.x, childBounds.x));
  const top = Math.floor(Math.min(bounds.y, childBounds.y));
  const right = Math.ceil(Math.max(bounds.x + bounds.width, childBounds.x + childBounds.width));
  const bottom = Math.ceil(Math.max(bounds.y + bounds.height, childBounds.y + childBounds.height));
  await widget.screenshot({ path: join(output, "creation-picker.png"), omitBackground: true,
    clip: {x:left, y:top, width:right-left, height:bottom-top} });
  await widget.keyboard.press("ArrowLeft");
  await createMenu.waitFor({state:"hidden"});
  assert.ok(await rootItem("添加组件").evaluate(el=>el===document.activeElement));
  await widget.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  send(point.x, point.y);
  await menu.waitFor();
  run(helper, "page-left-down", app.pid, 2, 2);
  await menu.waitFor({ state: "hidden" });
  send(point.x, point.y);
  await rootItem("添加组件").click();
  await createItem("小型格子").click();
  const tile = widget.locator('[data-kind="grid"]');
  const settings = widget.getByRole("dialog",{name:"组件设置",exact:true});
  const editing = widget.locator('.dw-workbench[data-editing="true"]');
  await tile.waitFor();
  report.squareGrid = await gridSize(tile, 2);
  assert.equal(await editing.count(),1);
  assert.equal(await editor.count(),0, "a new grid appears directly, before settings");
  assert.equal((await snapshot()).layout.pages.find(p=>p.name==="资料").cards.length,0);
  await tile.click({button:"right"});
  await settings.waitFor();
  assert.equal(await settings.getByLabel("宽度",{exact:true}).inputValue(),"2");
  assert.equal(await settings.getByLabel("高度",{exact:true}).inputValue(),"2");
  await settings.getByRole("button",{name:"增加宽度",exact:true}).click();
  await settings.getByLabel("高度",{exact:true}).fill("3");
  await settings.getByLabel("高度",{exact:true}).press("Tab");
  await settings.getByRole("checkbox",{name:"显示边框",exact:true}).uncheck();
  const tileRect=await tile.boundingBox(), settingsRect=await settings.boundingBox();
  const sx=Math.floor(Math.max(0,Math.min(tileRect.x,settingsRect.x)-8)), sy=Math.floor(Math.max(0,Math.min(tileRect.y,settingsRect.y)-8));
  const ex=Math.ceil(Math.min(point.width,Math.max(tileRect.x+tileRect.width,settingsRect.x+settingsRect.width)+8));
  const ey=Math.ceil(Math.min(point.height,Math.max(tileRect.y+tileRect.height,settingsRect.y+settingsRect.height)+8));
  await widget.screenshot({path:join(output,"组件右键设置.png"),omitBackground:true,clip:{x:sx,y:sy,width:ex-sx,height:ey-sy}});
  await settings.getByRole("button",{name:"设置内容",exact:true}).click();
  const contents = widget.getByRole("dialog",{name:"格子内容"});
  await contents.getByRole("button",{name:"取消",exact:true}).click();
  await settings.waitFor({state:"hidden"});
  const originalId = await tile.getAttribute("data-card");
  for (const [name,size] of [["中型格子",3],["大型格子",4]]) {
    await railAction(widget, "桌面操作");
    await rootItem("添加组件").click();
    await createItem(name).click();
    await until(name+" appears immediately in the existing draft",async () => await tile.count()===2);
    const spans=await tile.evaluateAll((nodes,original)=>nodes.filter(el=>el.dataset.card!==original)
      .map(el=>[el.style.gridColumnEnd,el.style.gridRowEnd]),originalId);
    assert.deepEqual(spans,[["span "+size,"span "+size]]);
    report.presetSizes ??= {};
    report.presetSizes[size] = await gridSize(tile.last(),size);
    await widget.getByRole("button",{name:"撤销",exact:true}).click();
    await until("undo deletes only the newly created grid",async()=>await tile.count()===1);
  }
  await railAction(widget,"桌面操作");
  await rootItem("添加组件").click();
  await createItem("快捷栏").click();
  await until("5×1 quick bar was added in the same draft",async()=>await tile.count()===2);
  const bar = tile.last();
  report.quickBar = await bar.evaluate(el=>{
    const box = el.getBoundingClientRect();
    return {width:box.width,height:box.height,columns:el.style.gridColumnEnd,rows:el.style.gridRowEnd};
  });
  assert.deepEqual([report.quickBar.columns,report.quickBar.rows],["span 5","span 1"]);
  const {track, gap}=report.squareGrid;
  assert.ok(Math.abs(report.quickBar.width - (5*track+4*gap)) < 1 && Math.abs(report.quickBar.height - track) < 1);
  assert.equal(await bar.locator("[data-launch-slot]").count(), 5);
  await bar.getByRole("button", {name:"向格子添加应用"}).click();
  await contents.waitFor();
  assert.equal(await contents.getByRole("textbox").count(),1);
  await contents.getByRole("button", {name:"取消",exact:true}).click();
  report.quickBar.addFromSlot = true;
  await widget.getByRole("button",{name:"撤销",exact:true}).click();
  await until("undo 5×1 quick bar",async()=>await tile.count()===1);
  await widget.getByRole("button",{name:"完成",exact:true}).click();
  const saved = await until("configured grid persisted at its original right-click cell on this page only", async () => {
    const { layout } = await snapshot();
    const page = layout.pages.find(item => item.name === "资料");
    const [folder] = page?.cards ?? [];
    return page?.cards.length === 1 && folder.kind === "grid" && folder.w===3 && folder.h===3 && folder.display?.no_border === true &&
      folder.x === point.col && folder.y === point.row &&
      layout.pages[0].cards.every(card => card.id !== folder.id) && folder;
  });
  const dragEnvironment={widget,report,run,app,helper,board,until,output,snapshot};
  await exerciseBlankGridDrag(dragEnvironment,tile,secondPage.id);
  await tile.click({button:"right"});
  assert.equal(await settings.count(),0,"component settings are available only while editing");
  await checkMode(widget,false);
  await rootItem("编辑模式").click();
  await checkMode(widget,true);
  assert.equal(await tile.getByText("移动整组",{exact:true}).count(),0);
  assert.ok(await tile.locator(".dw-drag-surface").evaluate(el=>
    !el.innerText.trim() && getComputedStyle(el).pointerEvents === "none" &&
    getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)"),
  "the transparent keyboard move target must not cover the grid or intercept its mouse input");
  await railAction(widget, "桌面操作");
  await rootItem("添加组件").click();
  await createItem("收纳格").click();
  const draftFolder = widget.locator('[data-kind="folder"]');
  await draftFolder.click({button:"right"});
  await settings.getByRole("button",{name:"设置内容",exact:true}).click();
  await editor.getByLabel("新格子名称").fill("待取消的收纳格");
  await editor.getByRole("button",{name:"确定",exact:true}).click();
  const hasFolder = snap => (snap.catalog.folders ?? []).some(f=>f.title==="待取消的收纳格");
  const beforeDiscard = await snapshot();
  assert.equal(hasFolder(beforeDiscard), false);
  await rail.getByRole("button",{name:firstPage.name,exact:true}).click();
  assert.equal(await activePage(widget),firstPage.id);
  await widget.getByRole("button",{name:"取消",exact:true}).click();
  await widget.getByRole("button",{name:"放弃修改",exact:true}).click();
  await checkMode(widget,false);
  assert.equal(await activePage(widget),secondPage.id,"discard returns to the page where editing began");
  await tile.waitFor();
  assert.equal(await draftFolder.count(),0);
  const afterDiscard=await snapshot();
  assert.equal(afterDiscard.revision,beforeDiscard.revision);
  report.modes.discard = { from:firstPage.name, restored:secondPage.name, unchangedRevision:afterDiscard.revision };
  assert.equal(hasFolder(afterDiscard),false);
  assert.equal(afterDiscard.layout.pages.find(p=>p.name==="资料").cards.length,1);
  // A saved app shortcut can outlive its target. Exercise the actual page icon
  // without adding to the user's Desktop/Start Menu or launching another app.
  const next = await snapshot();
  const secondary = next.layout.pages.find(page => page.name === "资料");
  secondary.cards.push({ id:"qa-saved-app",kind:"application",resource_id:"0-0000000000000000",x:0,y:0,w:1,h:1 });
  await invoke(widget,"desktop_workbench_request", {operation:"save",payload:{
    scope:next.scope,expected_revision:next.revision,layout:next.layout
  }});
  const appCard = widget.locator('[data-card="qa-saved-app"]');
  await appCard.waitFor();
  const iconPresentation = await appCard.evaluate(element => {
    const style = getComputedStyle(element);
    const caption = element.querySelector(".dw-card-title");
    return {
      background:style.backgroundColor, shadow:style.boxShadow,
      captionVisible:!!caption?.getClientRects().length, captionWrap:getComputedStyle(caption).whiteSpace,
      captionOverflow:getComputedStyle(caption).textOverflow,
      extraDetails:element.querySelectorAll(".dw-card-bottom,.dw-card-top svg").length
    };
  });
  report.minimalIcon = iconPresentation;
  assert.equal(await appCard.getAttribute("data-icon-tile"),"glass");
  assert.notEqual(iconPresentation.background,"rgba(0, 0, 0, 0)");
  assert.notEqual(iconPresentation.shadow,"none");
  assert.equal(iconPresentation.captionVisible,true);
  assert.equal(iconPresentation.captionWrap,"nowrap");
  assert.equal(iconPresentation.captionOverflow,"ellipsis");
  assert.equal(iconPresentation.extraDetails,0);
  const openIcon=appCard.locator(".dw-open-card");
  report.shortcutName=await exerciseMinimalIcon(widget,openIcon,await openIcon.getAttribute("data-icon-name"),
    appCard.locator(".dw-card-title"),join(output,"图标名称.png"));
  const savedIcon = await appCard.boundingBox();
  await exerciseSimpleDrag(dragEnvironment,appCard,firstPage.id,secondary.id);
  await exerciseIconMenu(dragEnvironment,appCard,"loose");
  assert.deepEqual(await appCard.boundingBox(),savedIcon);
  // A drop ends with the pointer over the icon. Compare resting artwork, not the hover animation.
  await widget.mouse.move(point.width*.65,point.height*.65);
  await settleArtwork(appCard);
  const shortcutArt = appCard.locator(".dw-shortcut-icon");
  const artWidth = () => shortcutArt.evaluate(el => el.getBoundingClientRect().width);
  const scale = () => widget.locator(".dw-workbench").getAttribute("data-icon-scale");
  const originalArt = await artWidth();
  wheelAt(120,"ctrl-shift");
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(await artWidth(),originalArt);
  assert.equal(await activePage(widget),secondPage.id);
  const shiftWheelUp = wheelAt(120,"shift");
  report.shiftWheel = {shiftWheelUp,originalArt};
  const larger = await until("Shift+wheel enlarges the shortcut from the wallpaper without changing pages", async () => {
    const width = await artWidth();
    report.shiftWheel.observed = {width,scale:await scale(),
      allowed:await widget.locator(".dw-workbench").getAttribute("data-desktop-wheel-icons")};
    return width > originalArt && width;
  });
  const zoom = await widget.context().newCDPSession(widget);
  try {
    await zoom.send("Input.dispatchMouseEvent",{type:"mouseWheel",modifiers:8,x:savedIcon.x+savedIcon.width/2,
      y:savedIcon.y+savedIcon.height/2,deltaX:0,deltaY:120});
    await until("Shift+wheel shrinks icon artwork over a WebView card",async () => await artWidth() === originalArt);
  } finally { await zoom.detach(); }
  const shiftWheelDown = wheelAt(-120,"shift");
  const smaller = await until("Shift+wheel shrinks icon artwork from the wallpaper",async () => {
    const width = await artWidth();
    return width < originalArt && width;
  });
  const smallScale = await scale();
  assert.deepEqual(await appCard.boundingBox(),savedIcon);
  await selectSimplePage(widget,firstPage.name);
  await selectSimplePage(widget,"资料");
  await until("saved icon density returns with its page",async () => await scale() === smallScale && await artWidth() === smaller);
  returnedLayer = await until("wallpaper is attached on return",()=>{ const state=layerState(); return state.visible && state.layer; });
  report.shiftWheel = {shiftWheelUp,shiftWheelDown,originalArt,larger,smaller,sameCard:savedIcon,samePage:"资料",ctrlShiftUnchanged:true};
  report.secondarySwitches=run(helper,"app-switches",app.pid,board.hwnd);
  assert.deepEqual(report.secondarySwitches.events,[]);
  assert.equal(report.secondarySwitches.hiddenSamples,0);
  assert.equal(report.secondarySwitches.parentChanges,0);
  assert.deepEqual(await appCard.boundingBox(),savedIcon);
  assert.equal(layerState().layer,returnedLayer);
  send(point.x,point.y);
  await rootItem("桌面管理").click();
  await widget.getByRole("menu",{name:"桌面管理"}).getByRole("menuitem",{name:"隐藏卡片看壁纸"}).click();
  await until("peeking on a secondary page hides both the board and its wallpaper",()=>{
    const state=layerState();
    return !state.visible && state.iconListVisible && !run(helper,"state",app.pid,"{}",board.hwnd).visible;
  });
  await invoke(main,"desktop_widget_set",{open:true});
  await until("the same secondary page returns after a temporary peek",()=>{
    const state=layerState();return state.visible && state.layer===returnedLayer;
  });
  assert.deepEqual(await appCard.boundingBox(),savedIcon);
  send(point.width-9,point.height-9);
  await menu.waitFor();
  const open = await until("secondary shortcut and menu keep their separate native regions",async () => {
    const popup = await menu.boundingBox();
    const checks = {savedIcon:[savedIcon.x+savedIcon.width/2,savedIcon.y+savedIcon.height/2],
      popup:[popup.x+popup.width/2,popup.y+popup.height/2],gap:[point.width*0.54,point.height*0.35]};
    const current=run(helper,"state",app.pid,JSON.stringify(checks),board.hwnd);
    return current.hits.savedIcon && current.recipients.savedIcon==="component" &&
      current.hits.popup && !current.hits.gap && current.recipients.gap==="page-wallpaper" && current;
  });
  await widget.keyboard.press("Escape");
  await menu.waitFor({state:"hidden"});
  assert.deepEqual(await appCard.boundingBox(),savedIcon);
  assert.equal(await activePage(widget),secondPage.id);
  report.secondaryMenu={savedShortcutBounds:savedIcon,hits:open.hits,recipients:open.recipients};
  await exerciseEdgeTransfer({widget,firstId:firstPage.id,secondId:secondary.id,snapshot,report,output,until});
  await enterEdit(widget);
  const start = await appCard.boundingBox(), end = await tile.boundingBox();
  await widget.mouse.move(start.x+start.width/2,start.y+start.height/2);
  await widget.mouse.down();
  await widget.mouse.move(end.x+end.width*.63,end.y+end.height*.44,{steps:12});
  await tile.locator('[data-grid-drop="ready"]').waitFor();
  const shortcutId = (await snapshot()).layout.pages.find(p=>p.id===secondary.id).cards.find(c=>c.id==="qa-saved-app").resource_id;
  await widget.mouse.up();
  const slot=tile.locator("[data-slot-id]");
  await slot.waitFor();
  assert.equal(await appCard.count(),0);
  assert.equal(await slot.getAttribute("data-slot-id"),shortcutId);
  await widget.getByRole("button",{name:"撤销",exact:true}).click();
  await appCard.waitFor();
  assert.equal(await slot.count(),0);
  await widget.getByRole("button",{name:"重做",exact:true}).click();
  await slot.waitFor();
  await widget.getByRole("button",{name:"完成",exact:true}).click();
  report.gridCollection=await until("grid drop replaces the loose icon with one saved shortcut", async()=>{
    const page=(await snapshot()).layout.pages.find(p=>p.id===secondary.id);
    const grid=page.cards.find(c=>c.kind==="grid");
    return !page.cards.some(c=>c.id==="qa-saved-app") && grid.shortcuts?.length===1 && grid.shortcuts[0]===shortcutId && {shortcutId,gridId:grid.id,undoRedo:true};
  });
  await enterEdit(widget);
  const beforeMove = await slot.elementHandle();
  await settleArtwork(slot);
  const fromSlot=await slot.locator(".dw-slot-art").boundingBox();
  const last=tile.locator("[data-launch-slot]").last();
  const toSlot=await last.boundingBox();
  await widget.mouse.move(fromSlot.x+fromSlot.width/2,fromSlot.y+fromSlot.height/2);
  await widget.mouse.down();
  await widget.mouse.move(toSlot.x+toSlot.width/2,toSlot.y+toSlot.height/2,{steps:10});
  await last.locator("xpath=self::*[@data-slot-hover='true']").waitFor();
  await widget.mouse.up();
  await until("shortcut occupies the selected empty cell",async()=>await last.getAttribute("data-slot-id")===shortcutId);
  assert.ok(await beforeMove.evaluate(el=>el.isConnected && el.dataset.launchSlot==="8"),
    "the shortcut node survives the drop without being recreated");
  await beforeMove.dispose();
  await widget.getByRole("button",{name:"完成",exact:true}).click();
  report.gridSlot=await until("the empty space before the icon is saved",async()=>{
    const snap=await snapshot();
    const grid=snap.layout.pages.find(p=>p.id===secondary.id).cards.find(c=>c.kind==="grid");
    return grid.shortcut_slots?.[shortcutId]===8 && {slot:8,version:snap.layout.version};
  });
  await exerciseSimpleGridDrag(dragEnvironment,tile,shortcutId,secondary.id);
  await exerciseIconMenu(dragEnvironment,slot,"slot");
  await widget.mouse.move(point.width*.65,point.height*.65);
  await settleArtwork(tile);
  await exerciseGridScale({widget, tile, wheelAt, report, until, output});
  await exercisePageBackdrop({widget, app, run, helper, until, report, board, output, activePage:secondPage.name, otherPage:firstPage.name});
  await enablePersistentIconLabels(widget,tile,report);
  await enterEdit(widget);
  const pageMenu = await pageOptions(widget);
  assert.equal(await pageMenu.getByRole("menuitem",{name:"删除此页",exact:true}).isEnabled(),true);
  await pageMenu.getByRole("menuitem",{name:"页面设置",exact:true}).click();
  await editor.getByText("更多设置",{exact:true}).click();
  await editor.getByLabel("卡片密度").selectOption("compact");
  await editor.getByRole("button",{name:"确定",exact:true}).click();
  await widget.getByRole("button",{name:"完成",exact:true}).click();
  await until("compact page saved", async ()=>(await snapshot()).layout.pages.find(p=>p.id===secondary.id).density==="compact");
  report.compactGrid = await gridSize(tile,3,"compact");
  await exerciseWallpaperModes({widget,run,helper,app,board,until,point,snapshot,report});
  await exerciseViewportScroll({widget, report, output, until});
  await selectSimplePage(widget,firstPage.name);
  await until("Explorer icon visible again on first page", () => {
    const state = layerState();
    return !state.layer && state.iconListVisible && state.iconCount === 1;
  });
  assert.equal(await widget.locator('[data-kind="grid"]').count(), 0);
  await selectSimplePage(widget,"资料");
  await widget.locator('[data-kind="grid"]').waitFor();
  await selectSimplePage(widget,firstPage.name);
  report.pageCreation = { firstPage: firstPage.name, secondaryPage: "资料", fixtureIconCount: layer.iconCount,
    board: board.hwnd, layer: layer.layer, icons: board.iconView, nativeRightClick: rightClick, picker: bounds,
    presets:[[2,2],[3,3],[4,4]], configuredGrid:{kind:saved.kind,w:saved.w,h:saved.h,display:saved.display},
    discardedFolderLeftBehind:hasFolder(afterDiscard),
    createSubmenu:childBounds, savedCell: [saved.x, saved.y], requestedCell: [point.col, point.row] };
  report.steps.push("A grid appears directly in edit mode, right-click settings change its span, and the saved grid remains on its original page. Ctrl+wheel and held-pointer edge transfers work in both directions.");
}
