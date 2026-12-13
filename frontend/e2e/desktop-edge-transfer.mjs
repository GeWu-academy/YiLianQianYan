import assert from "node:assert/strict";
import { join } from "node:path";
import { enterEdit } from "./desktop-mode-checks.mjs";

export const desktopCell = (widget, col, row) => widget.locator(".dw-scroll > .dw-grid").evaluate((grid, {col,row}) => {
  const rect = grid.getBoundingClientRect();
  const css = getComputedStyle(grid);
  const gap = parseFloat(css.columnGap), rowGap = parseFloat(css.rowGap);
  const dx = (rect.width+gap)/Number(css.getPropertyValue("--dw-columns"));
  const dy = parseFloat(css.gridAutoRows)+rowGap;
  return {col,row,x:rect.x+(col+.5)*dx-gap/2,y:rect.y+(row+.5)*dy-rowGap/2};
},{col,row});

/** Move the same saved icon with the mouse held across page unmounts in a Release WebView2. */
export async function exerciseEdgeTransfer({widget, firstId, secondId, snapshot, report, output, until}) {
  const id = "qa-saved-app";
  const card = widget.locator('[data-card="qa-saved-app"]');
  const tab = widget.locator("[data-desktop-scroll][data-page]");
  const button = name => widget.getByRole("button", {name, exact:true});
  const firstPage = () => tab.getAttribute("data-page").then(value => value === firstId);
  const secondPage = () => tab.getAttribute("data-page").then(value => value === secondId);
  const state = async () => (await snapshot()).layout.pages.flatMap(page =>
    page.cards.filter(item => item.id === id).map(item => ({page:page.id,x:item.x,y:item.y})));
  const from = await state();
  assert.equal(from.length,1);
  assert.equal(from[0].page,secondId);
  const begin = async () => {
    const box = await card.boundingBox();
    assert.ok(box);
    await widget.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await widget.mouse.down();
  };
  const viewport = await widget.evaluate(() => ({width:innerWidth,height:innerHeight}));
  const moveEdge = async (previous) => {
    await widget.mouse.move(viewport.width*0.45,previous ? 8 : viewport.height-8,{steps:12});
    if (previous && !report.edgeHint) {
      const hint = widget.locator('[data-page-edge="previous"]');
      await hint.waitFor();
      report.edgeHintGeometry = await hint.evaluate(async edge => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const pill = edge.querySelector(".dw-edge-hint");
        const rect = pill.getBoundingClientRect();
        return {text:pill.innerText, center:rect.x+rect.width/2, width:rect.width, top:rect.y,
          toolbarBottom:document.querySelector(".dw-finish").getBoundingClientRect().bottom};
      });
      const geometry = report.edgeHintGeometry;
      report.edgeHint = geometry.text;
      assert.ok(geometry.width > 0 && geometry.width <= 210 && geometry.top >= geometry.toolbarBottom,
        "the compact hint stays below the editing controls");
      assert.ok(Math.abs(geometry.center - viewport.width * 0.45) <= 2, "page hint follows the drag");
      await widget.screenshot({path:join(output,"顶部拖拽翻页.png"),omitBackground:true,
        clip:{x:0,y:0,width:viewport.width,height:Math.min(160,viewport.height)}});
    }
    await until("destination page visible with pointer held",previous ? firstPage : secondPage);
  };
  await enterEdit(widget);
  await begin();
  await moveEdge(true);
  assert.deepEqual(await state(),from,"preview must not persist a move");
  await widget.keyboard.press("Escape");
  await widget.mouse.up();
  await until("Escape returns the drag to its source page",secondPage);
  assert.deepEqual(await state(),from);
  await begin();
  await moveEdge(true);
  const to = await desktopCell(widget,3,4);
  await widget.mouse.move(to.x,to.y,{steps:12});
  await widget.screenshot({path:join(output,"跨页拖放.png"),omitBackground:true});
  await widget.mouse.up();
  await card.waitFor();
  await button("撤销").click();
  await until("undo follows the icon to its source",secondPage);
  await card.waitFor();
  await button("重做").click();
  await until("redo follows the icon to its destination",firstPage);
  await card.waitFor();
  await button("完成").click();
  const dropped = [{page:firstId,x:to.col,y:to.row}];
  await until("first-page drop matches release cell in SQLite",async () => {
    const current = await state(); return JSON.stringify(current) === JSON.stringify(dropped);
  });
  await enterEdit(widget);
  await begin();
  await moveEdge(false);
  const back = await desktopCell(widget,7,4);
  await widget.mouse.move(back.x,back.y,{steps:12});
  await widget.mouse.up();
  await card.waitFor();
  await button("完成").click();
  await until("restored second-page icon persisted once",async () => {
    const items = await state();
    return items.length===1 && items[0].page===secondId && items[0].x===back.col && items[0].y===back.row;
  });
  assert.equal(await secondPage(),true);
  report.edgeTransfer = {from,upward:dropped,downward:await state(),cancelled:true,undoRedo:true};
}
