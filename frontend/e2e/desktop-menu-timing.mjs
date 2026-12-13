import assert from "node:assert/strict";

// Capture DOM insertion and two animation frames in WebView2 itself. Polling from
// Node would charge process launch, CDP round trips and locator waits to the menu.
export async function measureDesktopMenu(widget, {x, y, post, hover = false}) {
  await widget.mouse.move(4, 4);
  await widget.evaluate(({x, y, native, hover}) => {
    const now = () => performance.timeOrigin + performance.now();
    const times = {};
    const activation = hover ? "pointerover" : "click";
    const start = event => {
      if (event.target.closest('[data-branch="system"]')) times.activate ??= now();
    };
    const frame = name => requestAnimationFrame(() => requestAnimationFrame(() => {
      times[name] = now();
    }));
    const observer = new MutationObserver(() => {
      const root = document.querySelector('.dw-menu-root');
      if (root && !times.root) {
        times.root = now();
        frame("rootFrame");
      }
      const branch = document.querySelector('.dw-shell-section');
      if (!branch) return;
      if (!times.branch) {
        times.branch = now();
        frame("branchFrame");
      }
      if (!times.loaded && !branch.querySelector('[role="status"]')) {
        times.loaded = now();
        frame("readyFrame");
      }
    });
    document.addEventListener(activation, start, true);
    observer.observe(document.body, {childList:true, subtree:true});
    window.__menuMeasurement = { times, stop() {
      observer.disconnect();
      document.removeEventListener(activation, start, true);
      delete window.__menuMeasurement;
    }};
    if (!native) {
      times.sent = now();
      document.querySelector(".dw-workbench").dispatchEvent(new MouseEvent("contextmenu", {
        bubbles:true, cancelable:true, button:2, clientX:x, clientY:y,
      }));
    }
  }, {x, y, native:!!post, hover});
  try {
    const source = post?.(x,y);
    await widget.waitForFunction(() => window.__menuMeasurement.times.rootFrame);
    const menu = widget.getByRole("menu",{name:"桌面操作", exact:true});
    const system = menu.getByRole("menuitem",{name:"Windows 桌面",exact:true});
    if (hover) await system.hover();
    else await system.click();
    await widget.waitForFunction(() => window.__menuMeasurement.times.readyFrame);
    const t = await widget.evaluate(() => ({
      ...window.__menuMeasurement.times,
      entries:document.querySelectorAll(".dw-shell-items button").length,
      full:!!document.querySelector(".dw-native-menu:enabled"),
    }));
    const sent = source?.postedAtMs ?? t.sent;
    assert.ok(sent && t.activate && t.branch && t.full, "root and Windows submenu are usable");
    const ms = n => Math.round(n * 10) / 10;
    await widget.keyboard.press("Tab");
    await menu.waitFor({state:"hidden"});
    return {
      event:source?.message ?? "WebView2 contextmenu", activation:hover?"hover":"click",
      rootDomMs:ms(t.root - sent), rootTwoFramesMs:ms(t.rootFrame - sent),
      nativeRegionMs:source?.regionMs,
      submenuDomMs:ms(t.branch - t.activate), submenuTwoFramesMs:ms(t.branchFrame - t.activate),
      shellSettledMs:ms(t.loaded - t.activate), shellTwoFramesMs:ms(t.readyFrame - t.activate),
      nativeCommandCount:t.entries, fullMenuAvailable:t.full,
    };
  } finally {
    await widget.evaluate(() => window.__menuMeasurement.stop());
  }
}
