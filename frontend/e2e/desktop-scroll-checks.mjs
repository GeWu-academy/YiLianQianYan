import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const button = (page, name) => page.getByRole("button", { name, exact: true });

async function measureCanvas(widget) {
  return widget.locator(".dw-scroll").evaluate(pane => {
    const bounds = pane.getBoundingClientRect();
    const grid = pane.querySelector(":scope > .dw-grid");
    const css = getComputedStyle(grid);
    const dock = pane.querySelector('[data-kind="grid"][data-short="true"]');
    const dockRect = dock?.getBoundingClientRect();
    const slots = pane.querySelector(".dw-slot-grid");
    const last = slots?.querySelector('[data-slot-id]');
    const icon = last?.querySelector(".dw-slot-art")?.getBoundingClientRect();
    const scrollButtons = ["向上查看桌面内容", "向下查看桌面内容"].map(name => {
      const button = document.querySelector(`button[aria-label="${name}"]`);
      return !button?.getClientRects().length ? "absent" : button.disabled ? "disabled" : "ready";
    });
    return {
      viewport: [innerWidth, innerHeight], width: pane.clientWidth, height: pane.clientHeight,
      scrollHeight: pane.scrollHeight, scrollWidth: pane.scrollWidth, scrollTop: pane.scrollTop,
      excess: pane.scrollHeight - pane.clientHeight, gutter: pane.offsetWidth - pane.clientWidth,
      columns: css.gridTemplateColumns.split(" ").length, rows: css.gridTemplateRows.split(" ").length,
      columnTrack: parseFloat(css.gridTemplateColumns),
      track: parseFloat(css.gridAutoRows),
      bottom: bounds.bottom, right: bounds.right, scrollButtons,
      dock: dockRect && { x:dockRect.x, y:dockRect.y, bottom:dockRect.bottom, height:dockRect.height },
      slots: slots && {
        excess: slots.scrollHeight - slots.clientHeight, horizontal: slots.scrollWidth - slots.clientWidth,
        gutter: slots.offsetWidth - slots.clientWidth, top: slots.scrollTop,
        active: last?.dataset.launchSlot, hit: icon && document.elementFromPoint(
          icon.x+icon.width/2, icon.y+icon.height/2)?.closest("[data-slot-id]") === last,
      },
    };
  });
}

function fits(page) {
  if (page.viewport[0] >= 840 && page.viewport[1] >= 420) {
    assert.equal(page.columns,22,"one visible desktop has 22 columns");
    assert.equal(page.rows,11,"one visible desktop has 11 rows");
    assert.ok(Math.abs(page.columnTrack-page.track)<0.03,"desktop tracks must be square");
  }
  assert.equal(page.excess, 0, "visible cards must not create extra rows");
  assert.equal(page.scrollTop, 0);
  assert.equal(page.scrollWidth, page.width);
  assert.equal(page.gutter, 0, "no native scrollbar track");
  assert.deepEqual(page.scrollButtons, ["absent", "absent"], "no scroll buttons on a page that fits");
}

export async function checkNormalCanvas(widget, report) {
  report.canvas = { normal: await measureCanvas(widget) };
  fits(report.canvas.normal);
}

export async function exerciseBottomDock({ widget, report, output, until, app, run, helper, board }) {
  const page = report.canvas;
  page.edit = await measureCanvas(widget);
  fits(page.edit);
  await button(widget, "添加组件").click();
  await widget.getByRole("menu", {name:"添加组件", exact:true}).getByRole("menuitem", {name:"快捷栏", exact:true}).click();
  const dock = widget.locator('[data-kind="grid"][data-short="true"]');
  await dock.waitFor();
  page.bottomDock = await measureCanvas(widget);
  const { right, height, bottom, track } = page.bottomDock;
  page.gutterPoint = [right - 5, height * 0.79];
  await widget.screenshot({path:join(output, "底行快捷栏.png"), omitBackground:true, animations:"disabled"});
  const spaceBelow = bottom - page.bottomDock.dock.bottom;
  assert.ok(spaceBelow >= -1 && spaceBelow < track + 20, "quick bar is in the last visible row");
  fits(page.bottomDock);
  assert.equal(page.bottomDock.slots.excess, 0, "quick bar slots do not scroll");
  assert.equal(page.bottomDock.slots.horizontal, 0);
  page.receiver = await until("empty scrollbar strip stays with Explorer", () => {
    const state = run(helper, "state", app.pid, JSON.stringify({ gutter:page.gutterPoint }), board.hwnd);
    return !state.hits.gutter && state.recipients.gutter === "icon-view" && state.recipients.gutter;
  });
  await button(widget, "撤销").click();
  const start = Date.now();
  await until("undo bottom dock and restore original editing canvas", () => dock.count().then(count=>count===0));
  const notice = widget.locator(".dw-status");
  assert.equal(await notice.innerText(), "已撤销上一步");
  const message = await notice.boundingBox();
  const center = [message.x + message.width / 2, message.y + message.height / 2];
  assert.ok(Math.abs(center[0] - page.edit.viewport[0] / 2) < 1, "undo feedback stays centered");

  const placement = widget.locator('.dw-avoidance summary[aria-label="摆放选项"]');
  const avoid = button(widget, "避让原生图标");
  assert.equal(await avoid.isVisible(), false);
  await placement.click();
  await avoid.waitFor();
  const rect = await avoid.boundingBox();
  const point = JSON.stringify({placement:[rect.x + 10, rect.y + rect.height / 2]});
  const receiver = () => run(helper, "state", app.pid, point, board.hwnd).recipients.placement;
  await until("placement options become interactive", () => receiver() === "component");
  await placement.click();
  await avoid.waitFor({state:"hidden"});
  await until("collapsing placement options releases that area", () => receiver() === "icon-view");
  page.placement = { expanded: "component", collapsed: "icon-view" };
  await notice.waitFor({state:"hidden", timeout:6000});
  const atMessage = JSON.stringify({notice:center});
  await until("dismissed feedback releases its region while editing", () =>
    run(helper, "state", app.pid, atMessage, board.hwnd).recipients.notice === "icon-view");
  page.notice = { center, releasedAfterMs: Date.now() - start, recipient:"icon-view" };
}

/** Resize only the private WebView, leaving the host monitor and persisted layout unchanged. */
export async function exerciseViewportScroll({widget, report, output, until}) {
  const page = report.canvas;
  await widget.locator(".dw-status").waitFor({state:"hidden", timeout:6000});
  page.compact = await measureCanvas(widget);
  fits(page.compact);
  assert.equal(page.compact.slots.excess, 0);
  const cdp = await widget.context().newCDPSession(widget);
  const deviceScaleFactor = await widget.evaluate(() => devicePixelRatio);
  const resize = (width, height) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile:false });
  const capture = async filename => {
    const { data } = await cdp.send("Page.captureScreenshot", {format:"png"});
    await writeFile(join(output, filename), Buffer.from(data, "base64"));
  };
  try {
    page.screens = [];
    for (const [width,height] of [[1280,720],[1920,1080],[2560,1440]]) {
      await resize(width,height);
      const layout = await until("fit desktop at "+width+" x "+height,async()=>{
        const view=await measureCanvas(widget);
        return view.viewport[0]===width && view.viewport[1]===height && view.columns===22 &&
          view.rows===11 && !view.excess && view.slots?.hit && view;
      });
      fits(layout);
      page.screens.push(layout);
    }
    await resize(200, 560);
    page.projected = await until("3×3 grid projected to two columns", async () => {
      const state = await measureCanvas(widget);
      return state.columns === 2 && state.slots.excess > 0 && state;
    });
    fits(page.projected);
    assert.equal(page.projected.slots.horizontal, 0);
    assert.equal(page.projected.slots.gutter, 0);
    await widget.locator(".dw-slot-grid").hover();
    await widget.mouse.wheel(0, 400);
    page.narrow = await until("the projected last shortcut is reachable by wheel", async () => {
      const state = await measureCanvas(widget);
      return state.slots.top > 0 && state.slots.hit && state;
    });
    assert.equal(page.narrow.slots.active, "8");
    fits(page.narrow);
    await capture("窄屏格子.png");

    await resize(840, 300);
    const atEnd = end => until("only the correct direction is enabled at " + (end ? "bottom" : "top"), async () => {
      const state = await measureCanvas(widget);
      if (state.viewport[1] !== 300 || !state.excess) return;
      const [up, down] = state.scrollButtons;
      return end
        ? state.scrollTop >= state.excess - 1 && state.slots.hit && up === "ready" && down !== "ready" && state
        : state.scrollTop === 0 && !state.slots.hit && up !== "ready" && down === "ready" && state;
    });
    page.overflow = await atEnd(false);
    assert.equal(page.overflow.gutter, 0);
    assert.equal(page.overflow.slots.excess, 0);
    const card = await widget.locator(".dw-slot-grid").boundingBox();
    await widget.mouse.move(card.x + card.width / 2, (card.y + page.overflow.bottom) / 2);
    await widget.mouse.wheel(0, 400);
    page.reached = await atEnd(true);
    await capture("实际溢出.png");
    await button(widget, "向上查看桌面内容").click();
    await atEnd(false);
    await button(widget, "向下查看桌面内容").click();
    page.byButton = await atEnd(true);
    await button(widget, "向上查看桌面内容").click();
    page.backAtTop = await atEnd(false);
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
  page.restored = await until("restore the original canvas at its original scroll position", async () => {
    const state = await measureCanvas(widget);
    return state.columns === page.compact.columns && state.slots.hit && !state.excess
      && state.scrollButtons.every(value=>value === "absent") && state;
  });
  fits(page.restored);
  assert.equal(page.restored.slots.active, "8");
}
