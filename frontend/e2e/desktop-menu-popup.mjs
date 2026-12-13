// Simulate only the async native command, including a cancelled TrackPopupMenuEx.
// The DOM, keyboard, hit targets, layout and scrolling run in headless Edge.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { openDesktopMenu } from "./desktop-mode-checks.mjs";

const browser = await chromium.launch({channel:"msedge",headless:true});
const output = process.argv[3];
if (output) await mkdir(output,{recursive:true});
const cases = [];
try {
  const widget=await browser.newPage();
  const errors=[];
  widget.on("pageerror",error=>errors.push(error.message));
  await widget.addInitScript(()=>{
    let next=0;
    const handlers=new Map(), events=new Map();
    window.calls=[];
    window.dismissNative=()=>{
      const listener=events.get("desktop-workbench:gesture");
      handlers.get(listener)({event:"desktop-workbench:gesture",payload:{kind:"dismiss"}});
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label:"desktop-widget"}},
      transformCallback(handler){handlers.set(++next,handler);return next}, unregisterCallback(id){handlers.delete(id)},
      async invoke(cmd,args){
        if (cmd==="plugin:event|listen") events.set(args.event,args.handler);
        if (cmd.startsWith("plugin:event|")) return ++next;
        if (cmd==="desktop_workbench_request" && args.operation==="snapshot") return {
          scope:"menus",revision:1,low_memory:false,
          layout:{version:3,pages:Array.from({length:42},(_,n)=>({id:"p"+n,name:"页面 "+(n+1),groups:[],cards:[]}))},
          catalog:{conversations:[],workspaces:[],approvals:[],folders:[],covers:[]},
        };
        if (cmd==="desktop_workbench_monitors") return {visible:true,open:true,monitors:[]};
        if (cmd==="desktop_shortcuts" || cmd==="desktop_surface_icons") return [];
        if (cmd.startsWith("desktop_shell_menu_")) window.calls.push({cmd,...args});
        if (cmd==="desktop_shell_menu_open") return {session:"menu-"+(++next),items:[
          {index:1,label:"查看",submenu:true,enabled:true},
          ...Array.from({length:31},(_,n)=>({index:n+2,label:"系统命令 "+n,enabled:n!==1})),
        ]};
        if (cmd==="desktop_shell_menu_select") return new Promise(resolve=>{window.exitPopup=resolve});
      },
    };
  });
  await widget.goto("http://127.0.0.1:"+Number(process.argv[2]||4173)+"/floating/desktop-widget");
  widget.setDefaultTimeout(5000);
  const panels = widget.locator(".dw-context[role=menu]");
  const child = widget.getByRole("menu",{name:"Windows 桌面",exact:true});
  const command = child.getByRole("menuitem",{name:"查看",exact:true});
  const popup = widget.locator(".dw-menu-root[data-native-popup]");
  const rects=()=>panels.evaluateAll(nodes=>nodes.map(el=>{
    const {x,y,right,bottom,width,height}=el.getBoundingClientRect();
    const scroll=el.querySelector(".dw-menu-list")??el;
    return {x,y,right,bottom,width,height,bar:getComputedStyle(scroll).scrollbarWidth,
      gutter:scroll.clientLeft*2 + scroll.clientWidth - scroll.offsetWidth, excess:scroll.scrollWidth-scroll.clientWidth};
  }));
  const verify = async (width,height)=>{
    const bounds=await rects();
    assert.equal(bounds.length,2);
    const [main,flyout]=bounds;
    assert.ok(main.width<=157 && flyout.width<=173);
    for(const r of bounds) {
      assert.ok(r.x>=0 && r.y>=0 && r.right<=width && r.bottom<=height,JSON.stringify(bounds));
      assert.equal(r.bar,"none");
      assert.ok(Math.abs(r.gutter)<=1 && r.excess<=1,JSON.stringify(r));
    }
    assert.ok(main.right<=flyout.x||flyout.right<=main.x||main.bottom<=flyout.y||flyout.bottom<=main.y,
      "flyout must not cover its parent "+JSON.stringify(bounds));
    return bounds;
  };
  for(const [width,height,x,y] of [[1280,800,15,15],[1280,800,1272,790],[390,360,180,160],
    [320,260,315,250],[280,360,130,105],[240,370,10,320],[210,200,205,190]]) {
    await widget.setViewportSize({width,height});
    const root=await openDesktopMenu(widget,{x,y});
    await root.getByRole("menuitem",{name:"Windows 桌面",exact:true}).click();
    await command.waitFor();
    const down=child.getByRole("button",{name:"向下查看更多命令"});
    await down.waitFor();
    await down.click();
    const list=child.locator(".dw-menu-list");
    assert.ok(await list.evaluate(el=>el.scrollTop>0));
    await widget.keyboard.press("End");
    assert.ok(await child.locator(".dw-native-menu").evaluate(el=>el===document.activeElement));
    await widget.keyboard.press("Home");
    assert.ok(await command.evaluate(el=>el===document.activeElement));
    await command.click();
    await popup.waitFor();
    await widget.evaluate(()=>{
      window.dispatchEvent(new Event("blur"));
      document.body.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0}));
      window.dismissNative();
    });
    const bounds=await verify(width,height);
    const selection=await widget.evaluate(()=>window.calls.at(-1));
    assert.equal(selection.cmd,"desktop_shell_menu_select");
    assert.ok(selection.parents[0]<=Math.min(...bounds.map(r=>r.x)) && selection.parents[2]>=Math.max(...bounds.map(r=>r.right)));
    assert.ok(selection.left ? selection.x<selection.parents[0] : selection.x>selection.parents[2]);
    if(output) await widget.screenshot({path:join(output,"菜单-"+width+"x"+height+"-"+x+".png"),animations:"disabled"});
    await widget.evaluate(()=>window.exitPopup(false));
    await popup.waitFor({state:"detached"});
    assert.ok(await command.evaluate(el=>el===document.activeElement));
    await widget.keyboard.press("ArrowRight");
    await popup.waitFor();
    assert.equal(await widget.evaluate(()=>window.calls.at(-1).session),selection.session);
    await widget.evaluate(()=>window.exitPopup(true));
    await root.waitFor({state:"hidden"});
    await openDesktopMenu(widget,{x,y});
    await root.getByRole("menuitem",{name:"切换页面",exact:true}).click();
    const pages=widget.getByRole("menu",{name:"切换页面",exact:true});
    const last=pages.getByRole("menuitemradio",{name:"页面 42",exact:true});
    const choices=pages.locator(".dw-menu-list");
    await choices.hover();
    await widget.mouse.wheel(0,2600);
    await widget.waitForFunction(()=>{
      const list=document.querySelector(".dw-menu-list");
      return list.scrollTop>0 && list.scrollTop+list.clientHeight>=list.scrollHeight-1;
    });
    await verify(width,height);
    assert.ok(await last.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),"last menu item is clickable without an extra scrollbar");
    await last.click();
    await root.waitFor({state:"hidden"});
    await widget.locator('.dw-scroll[data-page="p41"]').waitFor();
    cases.push({width,height,x,y,bounds,selection,lastPageHit:true});
  }
  assert.deepEqual(errors,[]);
  if(output) await writeFile(join(output,"菜单尺寸与取消.json"),JSON.stringify(cases,null,2));
  console.log("PASS",cases.length,"Edge layouts with simulated Windows submenu lifecycle");
} finally {await browser.close()}
