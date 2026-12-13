import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkDesktopDialogs({ page, web, evidenceDir }) {
  const samples = [];
  // Individual editors share the frame even when one contains a long form.
  const sections = ["model", "tts", "stt", "appearance", "navigation", "permissions",
    "workspace-services", "resource-policy", "learning-review", "search", "vision", "image",
    "embedding", "model-pools", "agent", "compaction", "sandbox", "extensions"];
  const dialog = page.getByRole("dialog");
  async function inspect(name, layout, viewport) {
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("data-layout"), layout, name);
    const frame = await dialog.evaluate(async node => {
      await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    });
    assert.ok(frame.x >= -1 && frame.y >= -1, name + " starts outside the window");
    assert.ok(frame.x + frame.width <= viewport.width + 1 &&
      frame.y + frame.height <= viewport.height + 1, name + " extends beyond the window");
    await page.keyboard.press("Tab");
    assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)), name + " lost focus");
    samples.push({ name, layout, viewport, ...frame });
    return frame;
  }
  for (const viewport of [{width:1366,height:768},{width:800,height:600}]) {
    await page.setViewportSize(viewport);
    let editorFrame;
    for (const section of sections) {
      await page.goto(web + "/settings?section=" + section, {waitUntil:"domcontentloaded"});
      const frame = await inspect(section, "editor", viewport);
      if (!editorFrame) editorFrame = frame;
      assert.equal(Math.round(frame.height), Math.round(editorFrame.height), section);
      assert.equal(Math.round(frame.width), Math.round(editorFrame.width), section);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state:"hidden" });
    }
    await page.goto(web + "/workspaces", {waitUntil:"domcontentloaded"});
    const open = page.getByRole("button", {name:"新建空间",exact:true});
    await open.click();
    const creation = await inspect("新建空间","editor",viewport);
    assert.equal(Math.round(creation.width), Math.round(editorFrame.width));
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.ok(await open.evaluate(element => element === document.activeElement), "空间编辑器关闭后应回到新建按钮");
    await page.getByRole("link",{name:"跨空间成果"}).click();
    await inspect("跨空间成果","viewer",viewport);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    await page.goto(web + "/more", {waitUntil:"domcontentloaded"});
    for (const action of ["学习", "创作"]) {
      await page.getByRole("button",{name:action,exact:true}).click();
      const picker = page.getByRole("dialog",{name:"选择" + action + "空间",exact:true});
      await picker.waitFor();
      const dimensions = await inspect(action + "空间", "editor", viewport);
      assert.equal(Math.round(dimensions.width), Math.round(editorFrame.width));
      assert.equal(Math.round(dimensions.height), Math.round(editorFrame.height));
      await page.keyboard.press("Escape");
      await picker.waitFor({state:"hidden"});
    }
  }
  await writeFile(join(evidenceDir,"dialog-geometry.json"),JSON.stringify(samples,null,2));
}
