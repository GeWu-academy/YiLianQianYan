import assert from "node:assert/strict";
import { join } from "node:path";
import { enterEdit, selectSimplePage } from "./desktop-mode-checks.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });

export async function railAction(widget, action) {
  const rail = widget.getByRole("navigation", { name: "桌面分页" });
  const trigger = button(rail, "桌面工具");
  const group = rail.getByRole("group", { name: "桌面工具选项" });
  if (!await group.isVisible()) await trigger.click();
  await button(group, action).click();
}

export async function gridSize(tile, span, density = "comfortable") {
  const measure = await tile.evaluate(element => {
    const box = element.getBoundingClientRect();
    const layout = getComputedStyle(element.closest(".dw-grid"));
    const panel = element.closest(".dw-scroll");
    const style = getComputedStyle(panel);
    const slots = getComputedStyle(element.querySelector(".dw-slot-grid"));
    return {
      width: box.width, height: box.height,
      availableWidth: panel.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),
      availableHeight: panel.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom),
      track: parseFloat(layout.gridAutoRows), gap: parseFloat(layout.columnGap),
      cellX: parseFloat(slots.gridTemplateColumns), cellY: parseFloat(slots.gridTemplateRows),
    };
  });
  const gap = density === "compact" ? 5 : 6;
  const track = Math.min((measure.availableWidth-21*gap)/22,(measure.availableHeight-10*gap)/11);
  assert.ok(Math.abs(measure.track-track)<0.02, JSON.stringify(measure));
  assert.equal(measure.gap, gap);
  const expected = track * span + gap * (span - 1);
  assert.ok(Math.abs(measure.width - expected) < 1 && Math.abs(measure.height - expected) < 1, JSON.stringify(measure));
  assert.ok(measure.cellX > 0 && Math.abs(measure.cellX - measure.cellY) < 1, "grid slots must be square");
  return measure;
}

export async function exerciseWorkbenchTools({widget, app, run, helper, until, report, board, output}) {
  const rail = widget.getByRole("navigation", { name: "桌面分页" });
  const tools = button(rail, "桌面工具");
  const group = rail.getByRole("group", { name: "桌面工具选项" });
  await tools.waitFor();
  assert.ok(!await group.isVisible(), "secondary commands stay collapsed before first use");
  await tools.focus();
  await widget.keyboard.press("ArrowLeft");
  await group.waitFor();
  await button(rail,"新建桌面页").waitFor();
  for (const name of ["管理台", "整理桌面图标", "桌面操作"]) await button(group, name).waitFor();
  const rect = await button(group, "整理桌面图标").boundingBox();
  const center = [rect.x + rect.width / 2, rect.y + rect.height / 2];
  const recipient = () => run(helper,"state",app.pid,JSON.stringify({command:center}),board.hwnd).recipients.command;
  await until("expanded tool is in the native region", () => recipient() === "component");
  await widget.screenshot({path:join(output,"桌面工具.png"),omitBackground:true,animations:"disabled"});
  await widget.keyboard.press("Escape");
  await group.waitFor({state:"hidden"});
  await until("collapsed tool releases its native region", () => recipient() === "icon-view");
  report.railTools = { center, expanded: "component", collapsed: "icon-view", keyboard: true };
}

async function checkClockContrast(clock) {
  const style = await clock.evaluate(async card => {
    await Promise.allSettled(card.getAnimations({subtree:true})
      .filter(animation=>animation instanceof CSSTransition).map(animation=>animation.finished));
    const canvas = document.createElement("canvas").getContext("2d");
    const alpha = element => {
      canvas.clearRect(0,0,1,1);
      canvas.fillStyle = getComputedStyle(element).backgroundColor;
      canvas.fillRect(0,0,1,1);
      return canvas.getImageData(0,0,1,1).data[3];
    };
    return {
      alpha:alpha(card),
      text:[".dw-clock-time",".dw-clock-date"].map(selector => {
        const css = getComputedStyle(card.querySelector(selector));
        return {color:css.color, shadow:css.textShadow};
      }),
      controls:[".dw-icon",".dw-resize-corner"].map(selector => alpha(card.querySelector(selector))),
    };
  });
  for (const line of style.text) {
    assert.equal(line.color,"rgb(255, 255, 255)");
    assert.notEqual(line.shadow,"none");
  }
  assert.ok(style.controls.every(alpha=>alpha > 0), "clock settings and resize handle retain a contrasting background");
  return style;
}

export async function exerciseAppearance({widget, app, run, helper, until, report, board, output}) {
  const surface = widget.locator(".dw-workbench");
  const panel = widget.getByRole("dialog", { name: "桌面样式", exact: true });
  const appearance = () => surface.getAttribute("data-appearance");
  const open = async () => {
    await button(widget,"桌面样式").click();
    await panel.waitFor();
    await checkStyleBounds(panel);
  };
  const dismiss = async () => {
    await widget.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    assert.equal(await surface.getAttribute("data-editing"),"true","Esc should only close the style popup");
  };
  const before = await appearance();
  assert.equal(before, "glass");
  const clock = widget.locator("[data-card=clock]");
  await clock.click({button:"right"});
  const settings = widget.getByRole("dialog", {name:"组件设置", exact:true});
  await settings.getByRole("checkbox", {name:"显示背景", exact:true}).uncheck();
  await widget.keyboard.press("Escape");
  await settings.waitFor({state:"hidden"});
  report.transparentClock = await checkClockContrast(clock);
  assert.equal(report.transparentClock.alpha, 0);
  await button(widget,"撤销").click();
  await until("clock background restored",async()=>await clock.getAttribute("data-no-background") === null);
  await open();
  const dark = button(panel,"暮色");
  await dark.waitFor();
  const rect = await dark.boundingBox();
  const sample = { style:[rect.x+rect.width/2, rect.y+rect.height/2] };
  await until("style preset has a native click region", () => {
    const hit = run(helper, "state", app.pid, JSON.stringify(sample), board.hwnd);
    return hit.hits.style && hit.recipients.style === "component";
  });
  await dark.click();
  await until("dark material preview", async () => await appearance() === "dark");
  assert.equal(await dark.getAttribute("aria-pressed"), "true");
  const spacing = panel.getByRole("slider", { name:"格子间距", exact:true });
  const renderedGap = () => widget.locator(".dw-scroll > .dw-grid").evaluate(grid => {
    const css = getComputedStyle(grid);
    return [parseFloat(css.rowGap), parseFloat(css.columnGap)];
  });
  const readControls = async () => {
    const result = {};
    for (const name of ["玻璃浓度","圆角","格子间距"]) {
      const slider = panel.getByRole("slider",{name,exact:true});
      result[name] = await slider.inputValue();
    }
    for (const name of ["图标底板","显示名称","动态光效"]) {
      result[name] = await panel.getByRole("checkbox",{name,exact:true}).isChecked();
    }
    return result;
  };
  const initial = await readControls();
  const gaps = { default: await renderedGap() };
  assert.deepEqual(gaps.default,[6,6]);
  assert.equal(initial["显示名称"],true,"fresh styles include one-line captions");
  assert.equal(initial["图标底板"],false,"loose icons initially have no individual glass tile");
  for (const name of ["玻璃浓度","圆角"]) {
    const slider = panel.getByRole("slider",{name,exact:true});
    await slider.press(await slider.inputValue() === await slider.getAttribute("max") ? "ArrowLeft" : "ArrowRight");
  }
  await spacing.press("Home");
  gaps.min = await renderedGap();
  assert.deepEqual(gaps.min,[2,2]);
  await spacing.press("End");
  gaps.max = await renderedGap();
  assert.deepEqual(gaps.max,[18,18]);
  for (const name of ["图标底板","显示名称","动态光效"]) {
    await panel.getByRole("checkbox",{name,exact:true}).click();
  }
  const adjusted = await readControls();
  for (const name of Object.keys(initial)) assert.notEqual(initial[name],adjusted[name],name+" responds to input");
  const styleBounds = await checkStyleBounds(panel);
  await panel.screenshot({path:join(output,"桌面样式.png"),omitBackground:true,animations:"disabled"});
  await button(panel,"轻盈").click();
  await until("airy style preview", async () => await appearance() === "airy");
  report.airy = { controls:await readControls(), clock:await checkClockContrast(clock) };
  assert.equal(report.airy.controls["图标底板"],false);
  assert.equal(report.airy.controls["显示名称"],adjusted["显示名称"]);
  assert.ok(report.airy.clock.alpha > 0 && report.airy.clock.alpha < 64, "airy clock uses a light tint");
  if (report.glass) assert.ok(report.airy.clock.alpha < report.glass.alpha);
  await panel.screenshot({path:join(output,"轻盈样式.png"),omitBackground:true,animations:"disabled"});
  await dismiss();
  await button(widget, "取消").click();
  await button(widget, "放弃修改").click();
  await until("style preview discarded", async () =>
    await appearance() === before && await surface.getAttribute("data-editing") === "false");
  gaps.discarded = await renderedGap();
  assert.deepEqual(gaps.discarded, gaps.default);
  await enterEdit(widget);
  await open();
  await dark.click();
  assert.deepEqual(await readControls(),initial,"discard restores the original controls");
  await dismiss();
  await button(widget, "完成").click();
  await until("explicit appearance commit",async () =>
    await appearance() === "dark" && await surface.getAttribute("data-editing") === "false");
  gaps.saved = await renderedGap();
  assert.deepEqual(gaps.saved, gaps.default);
  report.appearance = { before, preview: "dark", initial, adjusted, gaps, styleBounds, discarded: true, saved: await appearance() };
  await enterEdit(widget);
}

export async function exerciseMinimalIcon(widget, target, label, caption, imagePath) {
  const tooltip = widget.locator('.dw-card-tooltip[role="tooltip"]');
  assert.equal(await target.getAttribute("data-icon-name"),label);
  assert.ok(await caption.isVisible(),"normal browsing includes one line for the name");
  const name = await caption.evaluate(el=>{
    const style=getComputedStyle(el);
    return {whiteSpace:style.whiteSpace,overflow:style.textOverflow,
      clipped:el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1};
  });
  assert.equal(name.whiteSpace,"nowrap");
  assert.equal(name.overflow,"ellipsis");
  const app = target.locator("xpath=ancestor-or-self::article[@data-card]").first();
  assert.equal(await app.locator(".dw-card-bottom:visible,.dw-card-kind:visible,.dw-card-top:visible").count(),0);
  const before = await target.boundingBox();
  await target.hover();
  if (!name.clipped) {
    await target.focus();
    assert.equal(await tooltip.count(),0,"do not repeat an already visible name");
    assert.deepEqual(await target.boundingBox(),before);
    if (imagePath) await app.screenshot({path:imagePath,omitBackground:true,animations:"disabled"});
    return {label,name,positionStable:true};
  }
  await tooltip.waitFor();
  assert.equal(await tooltip.innerText(),label);
  assert.equal(await tooltip.count(),1);
  const bounds = await tooltip.boundingBox();
  const {width,height} = await widget.evaluate(()=>({width:innerWidth,height:innerHeight}));
  assert.ok(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=height);
  assert.deepEqual(await target.boundingBox(),before);
  if (imagePath) {
    const picture = await app.boundingBox();
    const x=Math.max(0,Math.min(picture.x,bounds.x)-12), y=Math.max(0,Math.min(picture.y,bounds.y)-12);
    const right=Math.min(width,Math.max(picture.x+picture.width,bounds.x+bounds.width)+12);
    const bottom=Math.min(height,Math.max(picture.y+picture.height,bounds.y+bounds.height)+12);
    await widget.screenshot({path:imagePath,omitBackground:true,animations:"disabled",clip:{x,y,width:right-x,height:bottom-y}});
  }
  await widget.mouse.move(width*.6,height*.75);
  await tooltip.waitFor({state:"hidden"});
  await widget.keyboard.press("Tab");
  await target.focus();
  await tooltip.waitFor();
  assert.equal(await tooltip.innerText(), label);
  assert.equal(await target.evaluate(el=>el===document.activeElement && el.matches(":focus-visible")),true);
  await widget.keyboard.press("Escape");
  await tooltip.waitFor({state:"hidden"});
  assert.deepEqual(await target.boundingBox(),before);
  return {label,name,hover:true,keyboardFocus:true,dismissedOnLeaveAndEscape:true,positionStable:true,bounds};
}

export async function enablePersistentIconLabels(widget, tile, report) {
  const panel = widget.getByRole("dialog", {name:"桌面样式",exact:true});
  await enterEdit(widget);
  await button(widget,"桌面样式").click();
  for(const name of ["图标底板","显示名称"]) {
    const preference=panel.getByRole("checkbox",{name,exact:true});
    assert.equal(await preference.isChecked(),name==="显示名称");
    await preference.check();
  }
  await widget.keyboard.press("Escape");
  await button(widget,"完成").click();
  await widget.locator('.dw-workbench[data-editing="false"][data-icon-labels="true"][data-icon-tiles="true"]').waitFor();
  await tile.locator(".dw-slot-label").waitFor();
  report.appearance.explicitIconLabelsAndTiles=true;
}

async function checkStyleBounds(panel) {
  const bounds = await panel.evaluate(el => {
    const {x, y, width, height} = el.getBoundingClientRect();
    return {
      x, y, width, height, widthAvailable: innerWidth, heightAvailable: innerHeight,
      content: el.scrollWidth, client: el.clientWidth,
    };
  });
  assert.ok(bounds.content <= bounds.client + 1 && bounds.x >= 0 && bounds.y >= 0 &&
    bounds.x + bounds.width <= bounds.widthAvailable && bounds.y + bounds.height <= bounds.heightAvailable,
    "style controls fit without clipping: " + JSON.stringify(bounds));
  assert.ok(Math.abs(bounds.width - Math.min(326, bounds.widthAvailable - 16)) < 1,
    "the materials panel must retain its own width after CSS chunk ordering");
  return bounds;
}

export async function exercisePageBackdrop({widget, app, run, helper, until, report, board, output, activePage, otherPage}) {
  const panel = widget.getByRole("dialog",{name:"桌面样式",exact:true});
  const wall = widget.locator(".dw-page-wall");
  const sample = await widget.evaluate(() => ({gap:[innerWidth*.65,innerHeight*.51]}));
  const gapOwner = () => run(helper,"state",app.pid,JSON.stringify(sample),board.hwnd).recipients.gap;
  const choose = async name => {
    await enterEdit(widget);
    await button(widget,"桌面样式").click();
    await panel.waitFor();
    await checkStyleBounds(panel);
    const preset = button(panel,name);
    await preset.click();
    await until("background selected",async()=>await preset.getAttribute("aria-pressed")==="true");
    await widget.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    await button(widget,"完成").click();
    await widget.locator('.dw-workbench[data-editing="false"]').waitFor();
  };
  await choose("星夜");
  await wall.waitFor();
  const artwork = await wall.evaluate(async element => {
    const src = getComputedStyle(element).backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
    const image = new Image();
    image.src = src;
    await image.decode();
    return { width:image.naturalWidth, height:image.naturalHeight, file:new URL(src).pathname };
  });
  assert.equal(artwork.file, "/backgrounds/night.png");
  assert.ok(artwork.width>0 && artwork.height>0);
  await until("page wallpaper owns the surface",()=>gapOwner()==="component");
  await widget.screenshot({path:join(output,"独立页星夜.png"),animations:"disabled"});
  await selectSimplePage(widget,otherPage);
  await wall.waitFor({state:"detached"});
  await until("Windows desktop stays exposed",()=>gapOwner()==="icon-view");
  await selectSimplePage(widget,activePage);
  await wall.waitFor();
  await choose("系统壁纸");
  await wall.waitFor({state:"detached"});
  await until("restoring the system wallpaper releases the full hit region",()=>gapOwner()==="page-wallpaper");
  report.pageBackdrop = { activePage, artwork, firstPage:"icon-view", selected:"component", restored:"page-wallpaper" };
}

export async function exerciseGridScale({widget, tile, wheelAt, report, until, output}) {
  const slot = tile.locator("[data-slot-id]");
  const art = slot.locator(".dw-slot-art");
  const size = async () => {
    const box = await art.boundingBox();
    assert.ok(box && box.width > 0 && Math.abs(box.width - box.height) < 1);
    return box.width;
  };
  const scale = async () => widget.locator(".dw-workbench").getAttribute("data-icon-scale");
  const read = async level => {
    await until("grid shortcut size level " + level, async () => await scale() === String(level));
    return size();
  };
  const small = await read(0);
  wheelAt(120, "shift");
  await read(1);
  const medium = await until("medium grid artwork grows", async () => {
    const width = await size();
    return width > small && width;
  });
  wheelAt(120, "shift");
  await read(2);
  const large = await until("large grid artwork grows", async () => {
    const width = await size();
    return width > medium && width;
  });
  assert.ok(small < medium && medium < large);
  const point = await art.boundingBox();
  const obstruction = await widget.evaluate(({x,y}) =>
    document.elementFromPoint(x,y)?.closest("[data-slot-id]")?.dataset.slotId,
    {x:point.x+point.width/2, y:point.y+point.height/2});
  assert.equal(obstruction,await slot.getAttribute("data-slot-id"),"last cell icon center must remain clickable");
  report.gridSizes = {small,medium,large,activeSlot:await slot.getAttribute("data-launch-slot")};
  await tile.screenshot({path:join(output,"格子末位.png"),omitBackground:true,animations:"disabled"});
}
