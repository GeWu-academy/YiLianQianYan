import assert from "node:assert/strict";
import { join } from "node:path";
import { activePage, checkMode } from "./desktop-mode-checks.mjs";
import { desktopCell } from "./desktop-edge-transfer.mjs";

async function center(node) {
  const box = await node.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  return {x:box.x + box.width/2, y:box.y + box.height/2};
}

export const settleArtwork = target => target.evaluate(async node => {
  await new Promise(resolve=>requestAnimationFrame(resolve));
  await Promise.allSettled(node.getAnimations({subtree:true})
    .filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished));
});

async function drag({widget, snapshot, until, output}, source, target, {cancel, edge, page, preview, shot} = {}) {
  await checkMode(widget,false);
  const before = await snapshot();
  // The empty part of a slot now moves the entire grid. Pick up the visible
  // artwork after it has settled into its new cell.
  const inGrid = await source.getAttribute("data-slot-id");
  if (inGrid) await settleArtwork(source);
  const from = await center(inGrid ? source.locator(".dw-slot-art") : source);
  const moving = widget.locator('.dw-workbench[data-card-moving="true"]');
  await widget.mouse.move(from.x,from.y);
  await widget.mouse.down();
  try {
    if (edge) {
      const screen = await widget.evaluate(() => ({width:innerWidth,height:innerHeight}));
      await widget.mouse.move(screen.width*.45, edge === "up" ? 8 : screen.height-8,{steps:10});
      await until("simple drag previews the adjacent page",async()=>await activePage(widget)===page);
    }
    const to = await target();
    await widget.mouse.move(to.x,to.y,{steps:12});
    await moving.waitFor({timeout:3000});
    await until("drag image follows the pointer",async()=>{
      const box=await widget.locator(".dw-move-ghost").boundingBox();
      return box && to.x>=box.x-1 && to.x<=box.x+box.width+1 && to.y>=box.y-1 && to.y<=box.y+box.height+1;
    });
    await checkMode(widget,false);
    if (preview) await preview.waitFor({timeout:3000}).catch(async error=>{
      const state = await widget.evaluate(({x,y}) => {
        const element = document.elementFromPoint(x,y);
        return {hit:element?.className, target:element?.closest("[data-launch-slot]")?.dataset.launchSlot,
          state:element?.closest("[data-launch-grid]")?.dataset.gridDrop, at:[x,y],
          source:document.querySelector("[data-slot-dragging]")?.dataset.launchSlot};
      },to);
      throw new Error(error.message+" "+JSON.stringify(state));
    });
    if (shot) await widget.screenshot({path:join(output,shot),omitBackground:true,animations:"disabled"});
    assert.equal((await snapshot()).revision,before.revision,"a held pointer cannot persist a drop");
    if (cancel) await widget.keyboard.press("Escape");
  } finally {
    await widget.mouse.up();
  }
  await moving.waitFor({state:"detached"});
  await widget.locator(".dw-move-ghost").waitFor({state:"detached"});
  assert.equal(await widget.locator("[data-move-source],[data-slot-dragging]").count(),0);
  await checkMode(widget,false);
  if (cancel) {
    const after = await snapshot();
    assert.equal(after.revision,before.revision);
    assert.deepEqual(after.layout,before.layout);
    return after;
  }
  const after = await until("a simple drop is automatically persisted", async()=>{
    const current = await snapshot();
    return current.revision > before.revision && current;
  });
  assert.equal(after.revision,before.revision+1,"one gesture saves exactly one layout revision");
  return after;
}

async function verifyLoose({widget,until}, snapshot, card, id, page, col, row) {
  const locations = snapshot.layout.pages.flatMap(p => p.cards.filter(c=>c.id===id)
    .map(c=>[p.id,c.x,c.y,c.w,c.h]));
  assert.deepEqual(locations,[[page,col,row,1,1]]);
  assert.equal(await activePage(widget),page);
  const cell = await desktopCell(widget,col,row);
  await until("saved and rendered icon centers agree",async()=>{
    const icon = await center(card);
    return Math.abs(icon.x-cell.x) <= 1 && Math.abs(icon.y-cell.y) <= 1;
  });
  return {page,col,row,revision:snapshot.revision};
}

export async function exerciseSimpleDrag(env, card, firstId, secondId) {
  const {widget,report,run,app,helper,board,until,snapshot} = env;
  const id = await card.getAttribute("data-card");
  const result = report.simpleDrag = {};
  result.start = await verifyLoose(env,await snapshot(),card,id,secondId,0,0);
  const cell = (x,y) => () => desktopCell(widget,x,y);
  const move = async (page,x,y,options) => {
    const after = await drag(env,card,cell(x,y),{...options,page});
    return verifyLoose(env,after,card,id,page,x,y);
  };
  const cancelled = await drag(env,card,cell(3,1),{cancel:true});
  result.cancelled = await verifyLoose(env,cancelled,card,id,secondId,0,0);
  result.moved = await move(secondId,3,1,{shot:"精简拖动.png"});
  const old = await desktopCell(widget,0,0), current = await desktopCell(widget,3,1);
  result.recipients = await until("native click area follows the simple icon", async () => {
    const points = {old:[old.x,old.y], current:[current.x,current.y]};
    const {recipients} = await run(helper,"state",app.pid,JSON.stringify(points),board.hwnd);
    return recipients.old==="page-wallpaper" && recipients.current==="component" && recipients;
  });
  result.returned = await move(secondId,0,0);
  result.previous = await move(firstId,3,4,{edge:"up",shot:"精简跨页.png"});
  result.restored = await move(secondId,0,0,{edge:"down"});
  assert.equal(result.restored.revision,result.start.revision+4);
  assert.equal(await widget.locator(".dw-alert").count(),0);
}

export async function exerciseBlankGridDrag(env, tile, pageId) {
  const {widget,report,snapshot,until}=env;
  const gridId=await tile.getAttribute("data-card");
  const grid = data => data.layout.pages.find(p=>p.id===pageId).cards.find(c=>c.id===gridId);
  const initial=grid(await snapshot());
  const empty=tile.locator('[data-launch-slot="4"].dw-slot-empty');
  const first=await desktopCell(widget,initial.x,initial.y);
  const next=await desktopCell(widget,initial.x+1,initial.y);
  const at=await center(empty);
  const right={x:at.x+next.x-first.x,y:at.y};
  const moved=await drag(env,empty,async()=>right,{shot:"空白格拖动.png"});
  assert.equal(grid(moved).x,initial.x+1);
  await until("grid follows its empty cell",async()=>Math.abs((await center(empty)).x-right.x)<1);
  const back=await drag(env,empty,async()=>at);
  const normalized = card => ({...card,display:{offset_x:0,offset_y:0,...card.display}});
  assert.deepEqual(normalized(grid(back)),normalized(initial));
  await until("restored grid origin",async()=>Math.abs((await center(empty)).x-at.x)<1);
  report.blankGridDrag={from:initial.x,to:grid(moved).x,restored:grid(back).x,revision:back.revision};
}

export async function exerciseSimpleGridDrag(env, grid, shortcutId, pageId) {
  const {widget,report} = env;
  const audit = report.simpleGridDrag = {};
  const loose = widget.locator('[data-kind="application"]');
  const slot = grid.locator("[data-slot-id]");
  const toSlot = n => grid.locator(`[data-launch-slot="${n}"]`);
  const page = data => data.layout.pages.find(p=>p.id===pageId);
  const savedGrid = data => page(data).cards.find(c=>c.kind==="grid");
  await grid.locator(".dw-slot-grid[data-grid-can-drop]").waitFor();
  const verifySlot = async (data, index) => {
    assert.deepEqual(savedGrid(data).shortcuts,[shortcutId]);
    assert.equal(savedGrid(data).shortcut_slots[shortcutId],index);
    assert.ok(!page(data).cards.some(c=>c.resource_id===shortcutId));
    await slot.waitFor();
    assert.equal(await slot.getAttribute("data-launch-slot"),String(index));
    assert.equal(await slot.getAttribute("data-slot-id"),shortcutId);
    return {index,revision:data.revision};
  };
  const middle = () => center(toSlot(4));
  audit.cancelled = await verifySlot(await drag(env,slot,middle,{cancel:true}),8);
  const moved = await drag(env,slot,middle,{preview:grid.locator('[data-launch-slot="4"][data-slot-hover="true"]'),
    shot:"精简格内换位.png"});
  audit.moved = await verifySlot(moved,4);
  const unpacked = await drag(env,slot,()=>desktopCell(widget,7,4));
  const outside = page(unpacked).cards.filter(c=>c.resource_id===shortcutId);
  assert.equal(outside.length,1);
  assert.equal(savedGrid(unpacked).shortcuts?.length ?? 0,0);
  audit.unpacked = await verifyLoose(env,unpacked,loose,outside[0].id,pageId,7,4);
  const packed = await drag(env,loose,()=>center(toSlot(8)),{
    preview:grid.locator('[data-launch-slot="8"][data-slot-preview]'),shot:"精简收纳.png"});
  audit.restored = await verifySlot(packed,8);
  assert.equal(audit.restored.revision,audit.cancelled.revision+3);
  assert.equal(await widget.locator(".dw-alert").count(),0);
}

/** The development fixture has real, isolated .lnk files whose only action writes a marker. */
export async function moveValidShortcuts(env, original, grid, memberId, pageId) {
  const {widget} = env;
  const card = widget.locator(`[data-card="${original.id}"]`);
  const right = () => desktopCell(widget,original.x+1,original.y);
  const start = () => desktopCell(widget,original.x,original.y);
  const moved = await drag(env,card,right);
  await verifyLoose(env,moved,card,original.id,pageId,original.x+1,original.y);
  const restored = await drag(env,card,start);
  await verifyLoose(env,restored,card,original.id,pageId,original.x,original.y);
  const member = grid.locator(`[data-slot-id="${memberId}"]`);
  const from = Number(await member.getAttribute("data-launch-slot"));
  const to = Number(await grid.locator("[data-launch-slot]:not([data-slot-id])").last().getAttribute("data-launch-slot"));
  for (const index of [to,from]) {
    await settleArtwork(grid);
    const saved = await drag(env,member,()=>center(grid.locator(`[data-launch-slot="${index}"]`)),{
      preview:grid.locator(`[data-launch-slot="${index}"][data-slot-hover="true"]`),
    });
    const page = saved.layout.pages.find(p=>p.id===pageId);
    assert.equal(page.cards.find(c=>c.kind==="grid").shortcut_slots[memberId],index);
    assert.equal(await member.getAttribute("data-launch-slot"),String(index));
  }
  const other = restored.layout.pages.find(p=>p.id===pageId).cards.find(c=>c.kind==="application" && c.id!==original.id);
  const peer = widget.locator(`[data-card="${other.id}"]`);
  const swapped = await drag(env,card,()=>center(peer));
  await verifyLoose(env,swapped,card,original.id,pageId,other.x,other.y);
  await verifyLoose(env,swapped,peer,other.id,pageId,original.x,original.y);
  const reversed = await drag(env,card,()=>center(peer));
  await verifyLoose(env,reversed,card,original.id,pageId,original.x,original.y);
  await verifyLoose(env,reversed,peer,other.id,pageId,other.x,other.y);
  const firstId = reversed.layout.pages[0].id;
  const outside = await drag(env,member,()=>desktopCell(widget,3,4),{edge:"up",page:firstId});
  const standalone = outside.layout.pages[0].cards.find(c=>c.resource_id===memberId);
  const lifted = widget.locator(`[data-card="${standalone.id}"]`);
  await verifyLoose(env,outside,lifted,standalone.id,firstId,3,4);
  assert.ok(!outside.layout.pages.find(p=>p.id===pageId).cards.find(c=>c.kind==="grid").shortcuts.includes(memberId));
  const repacked = await drag(env,lifted,()=>center(grid.locator(`[data-launch-slot="${from}"]`)),{
    edge:"down",page:pageId,preview:grid.locator(`[data-launch-slot="${from}"][data-slot-preview]`),
  });
  assert.ok(!repacked.layout.pages[0].cards.some(c=>c.id===standalone.id));
  assert.equal(repacked.layout.pages.find(p=>p.id===pageId).cards.find(c=>c.kind==="grid").shortcut_slots[memberId],from);
  return {loose:[original.x,original.x+1,original.x],slot:[from,to,from],
    swapped:[swapped.revision,reversed.revision],crossGrid:[outside.revision,repacked.revision]};
}
