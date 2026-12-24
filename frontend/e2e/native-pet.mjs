import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const button=(root,name)=>root.getByRole("button",{name,exact:true});
export async function exercisePet({main,context,app,invoke,run,helper,until,report}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const state=report.pet={};
  const board=await until("widget available",()=>context.pages().find(p=>p.url().includes("/floating/desktop-widget")));
  await invoke(board,"show_main_from_desktop_pet",{panel:"widgets"});
  const settings=main.getByRole("dialog",{name:"Windows 桌面美化"});
  await button(settings,"桌宠").click();
  const data=await main.evaluate(()=>{
    const canvas=document.createElement("canvas");canvas.width=130;canvas.height=240;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#8866ee";ctx.fillRect(15,20,100,200);ctx.clearRect(48,96,34,48);
    return canvas.toDataURL().split(",")[1];
  });
  await settings.locator('input[aria-label="选择桌宠立绘"]').setInputFiles({
    name:"pet-test.png",mimeType:"image/png",buffer:Buffer.from(data,"base64")
  });
  await settings.getByText(/已裁去透明留白/).waitFor();
  await button(settings,"全身").click();
  await settings.getByRole("checkbox",{name:"全屏时允许桌宠探头提醒"}).check();
  const open=async()=>{
    await button(settings,"显示桌宠").click();
    const pet=await until("pet available",()=>context.pages().find(p=>!p.isClosed()&&p.url().includes("/floating/pet")));
    await pet.locator(".pet-artwork[data-painted]").waitFor();
    return pet;
  };
  const pet=await open();
  await assert.rejects(invoke(main,"desktop_pet_regions",{width:1,height:1,runs:[]}));
  await assert.rejects(invoke(main,"desktop_pet_reminder"));
  await assert.rejects(invoke(pet,"desktop_pet_regions",{width:1,height:1,runs:[[0,0,2]]}));
  const window=await until("pet window",()=>run(helper,"work-window",app.pid,"小涟桌宠")[0]);
  const measure=async page=>{
    const r=await page.locator(".pet-artwork").boundingBox();
    const points={body:[r.x+r.width*.30,r.y+r.height*.5],gap:[r.x+r.width*.50,r.y+r.height*.5],corner:[1,1]};
    return run(helper,"state",app.pid,JSON.stringify(points),window.hwnd);
  };
  const full=await until("actual alpha mask",async()=>{
    const s=await measure(pet);
    return s.visible&&s.hits.body&&!s.hits.gap&&!s.hits.corner&&s;
  });
  assert(full.regionType>=2);
  state.full=full.hits;
  // A valid pet view must reach the native command, but the private desktop
  // has no fullscreen window yet. An unknown command would reject the invoke.
  assert.equal(await invoke(pet,"desktop_pet_reminder"),false);
  state.reminderRegistered=true;
  await button(settings,"半身").click();
  await until("body crop",async()=>await pet.evaluate(()=>innerHeight<140));
  await button(settings,"头像").click();
  await until("head crop",async()=>{
    const s=await measure(pet);
    return s.hits.body&&s.hits.gap&&!s.hits.corner;
  });
  await button(settings,"全身").click();
  await until("full crop restored",async()=>await pet.evaluate(()=>innerHeight>140));
  await pet.reload({waitUntil:"domcontentloaded"});
  await pet.locator(".pet-artwork[data-painted]").waitFor();
  await until("restored mask",async()=>{
    const s=await measure(pet);
    return s.hits.body&&!s.hits.gap;
  });
  state.poseReload=true;
  await main.evaluate(()=>{
    const channel=new BroadcastChannel("yilian-desktop-pet-chat");
    channel.postMessage({kind:"progress",ticket:"isolated-test",reminder:"10:00 待办提醒"});
    channel.close();
  });
  await button(pet,"10:00 待办提醒，点击查看").waitFor();
  state.bubble=true;
  report.steps.push("私有桌面导入透明立绘、三档取景、WebView2 重载、提醒气泡和窗口授权测试通过。原生区域命中身体，内部透明孔和透明边角穿透。");
  const foreground=spawn("python",["-X","utf8",helper,"fullscreen"],{windowsHide:true,stdio:["ignore","pipe","inherit"]});
  try{
    const [line]=await Promise.race([once(foreground.stdout,"data"),once(foreground,"exit").then(()=>{throw Error("fullscreen fixture unavailable")})]);
    if(String(line).trim()!=="foreground"){
      state.peek="SKIPPED_FOREGROUND";report.steps.push("私有桌面没有授予全屏窗口前台，未验证探头。");
    }else{
      await until("fullscreen hides pet",()=>!run(helper,"work-window",app.pid,"小涟桌宠")[0]?.visible);
      const started=await invoke(pet,"desktop_pet_reminder");
      if(!started){
        state.peek="SKIPPED_QUIET";report.steps.push("系统当前禁止提醒，全屏探头未运行。");
      }else{
        const sample=()=>run(helper,"state",app.pid,"{}",window.hwnd);
        const peek=await until("native edge peek",()=>{
          const s=sample();
          return s.visible&&s.rect[1]>full.rect[1]&&s.regions.length>0&&s;
        });
        assert.notEqual(peek.foreground.hwnd,window.hwnd);
        assert(peek.regions.length>0);
        assert(Math.max(...peek.regions.map(r=>r[3]))<(peek.rect[3]-peek.rect[1])*.67);
        await until("peek retracts",()=>!sample().visible);
        state.peek="PASS";
        report.steps.push("私有窗口覆盖屏幕后宠物隐藏，提醒时仅显示上半身，未取得焦点，并自动缩回。");
      }
    }
  }finally{
    if(foreground.exitCode===null){const exited=once(foreground,"exit");foreground.kill();await exited;}
  }
  await until("restore original position",async()=>{
    const s=await measure(pet);
    return s.visible&&s.rect.join()===full.rect.join();
  });
  await invoke(main,"close_floating_surface",{kind:"pet"});
  await until("pet closed",()=>pet.isClosed());
  await button(settings,"移除立绘").click();
  await button(settings,"确认移除副本").click();
  await settings.getByText("已移除本机副本，原图保留。").waitFor();
  state.cleanup=true;
}
