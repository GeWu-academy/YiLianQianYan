// Synthetic data only. Measure composited pixels of a transparent WebView,
// including the canvas and pseudo elements, rather than a single CSS opacity.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

async function alpha(p,selectors){
  const rects=await p.evaluate(list=>list.map(s=>{
    const r=document.querySelector(s).getBoundingClientRect();
    return [r.left,r.top,r.width,r.height].map(Math.round);
  }),selectors);
  const saved=await p.evaluate(()=>{
    const bg=document.body.style.background;
    document.body.style.removeProperty("background");
    return bg;
  });
  const clear=await p.addStyleTag({content:"html,body,#root{background:transparent!important}"});
  const png=await p.screenshot({omitBackground:true,animations:"disabled"});
  await clear.evaluate(el=>el.remove());
  await p.evaluate(bg=>document.body.style.setProperty("background",bg,"important"),saved);
  return p.evaluate(async({rects,data})=>{
    const img=new Image();img.src="data:image/png;base64,"+data;await img.decode();
    const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);
    if(ctx.getImageData(0,0,1,1).data[3]!==0)throw new Error("The wallpaper was not removed from the alpha probe");
    return rects.map(([x,y,w,h])=>{
      const pixels=ctx.getImageData(x+10,y+10,w-20,h-20).data;
      const histogram=new Uint32Array(256);
      for(let i=3;i<pixels.length;i+=4)histogram[pixels[i]]++;
      let left=pixels.length/4*.30;
      for(let i=0;i<256;i++)if((left-=histogram[i])<=0)return Math.round(i/2.55);
    });
  },{rects,data:png.toString("base64")});
}

export async function verifyDesktopTransparency({p,open,shot,out}){
  const baseline=process.argv.includes("--baseline");
  const pageId="studio-halo-daily";
  const id=i=>"1-"+String(i+1).padStart(16,"0");
  const card=(kind,x,y,w,h)=>({kind,id:kind+"-"+x+"-"+y,x,y,w,h});
  const grid=(x,y,w,h)=>({...card("grid",x,y,w,h),shortcuts:Array.from({length:w*h},(_,i)=>id(i))});
  const daily={id:pageId,name:"日常",groups:[],cards:[card("clock",11,1,4,7),card("agenda",15,1,6,7),
    grid(1,1,3,3),grid(4,1,3,3),grid(1,4,3,3),grid(4,4,3,3),grid(1,7,6,2),grid(8,9,6,1)]};
  const games={id:"studio-arcade-play",name:"游戏",groups:[],cards:[card("clock",1,0,4,2),
    ...Array.from({length:6},(_,i)=>({...card("game",i*3,2,3,4),resource_id:id(i)})),
    ...Array.from({length:8},(_,i)=>({...card("application",i+6,0,1,1),resource_id:id(i+6)}))]};
  const blank={id:"blank-unused",name:"空白",groups:[],cards:[]};
  const results={};
  await p.clock.setFixedTime(new Date("2026-12-20T15:28:00"));
  await p.addInitScript(()=>{
    const tone=sessionStorage.getItem("palette");
    if(tone==="none")return;
    const data=new Uint8Array(120*68*3);
    for(let i=0;i<data.length;i+=3){
      const x=i/3%120;
      const light=tone==="daylight"||tone==="split"&&x<60||tone==="adjacent"&&x<22||tone==="reverse"&&x>=22;
      data.set(light?[242,231,222]:[24,50,96],i);
    }
    window.testPalette=data;
  });
  const setDensity=async(strength,material="liquid")=>{
    await p.evaluate(({strength,material})=>{
      const key="yilian.desktop.appearance.mixed-test";
      const newValue=JSON.stringify({...JSON.parse(localStorage.getItem(key)),strength,material});
      localStorage.setItem(key,newValue);
      window.dispatchEvent(new StorageEvent("storage",{key,newValue}));
    },{strength,material});
    await p.waitForFunction(n=>document.querySelector(".dw-workbench").style.getPropertyValue("--dw-glass-strength")===n+"%",strength);
    await p.waitForTimeout(120);
  };
  await open("mix");
  const adjacent=["adjacent","reverse"];
  for(const tone of (process.argv.includes("--pair")?adjacent:[...adjacent,"night","daylight","split","none"])){
    for(const game of (adjacent.includes(tone)?[false]:[false,true])){
      const pages=game?[daily,blank,games]:[games,blank,daily];
      await p.evaluate(({pages,tone})=>{
        localStorage.setItem("mix",JSON.stringify({version:4,pages}));
        sessionStorage.setItem("palette",tone);
      },{pages,tone});
      await p.reload();
      const root=p.locator(".dw-workbench");
      await p.locator(game?".gs-poster":".ds-clock").first().waitFor();
      if(tone!=="none"){
        await p.waitForFunction(()=>document.querySelector(".dw-workbench")?.dataset.backdrop);
        if(!game)await p.locator("[data-kind=clock] canvas[data-ready]").waitFor();
      }
      const style=tone==="adjacent"?"linear-gradient(90deg,#e0d8b9,#c4cdbf 15%,#34394c 21%,#1a2a45)":
        tone==="reverse"?"linear-gradient(90deg,#1a2a45,#34394c 15%,#c4cdbf 21%,#e0d8b9)":tone==="daylight"?"url(/backgrounds/daylight.png) center/cover":tone==="split"
        ?"linear-gradient(100deg,#fff5eb 0%,#eddbd7 40%,#243e6c 53%,#071532 100%)":"url(/backgrounds/halo.png) center/cover";
      await p.evaluate(s=>document.body.style.setProperty("background",s,"important"),style);
      const target=game?[".gs-wall"]:["[data-kind=grid]","[data-kind=clock]","[data-kind=agenda]"];
      const key=(game?"games":"daily")+"-"+tone;
      const values=results[key]={};
      for(const n of [48,67,100]){
        await setDensity(n);
        values[n]=await alpha(p,target);
        if(!baseline&&!game&&tone!=="none"){
          const paints=await p.locator("[data-kind=grid] .dw-lens").evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el,"::before").backgroundColor));
          assert.equal(new Set(paints).size,1,"uniform backing at density "+n);
        }
        if(n===67&&tone!=="none"){
          if(!game){
            const panes=await p.locator("[data-kind=grid]").evaluateAll(nodes=>nodes.map(el=>{
              const lens=el.querySelector(".dw-lens");
              const css=getComputedStyle(el);
              return {
                scheme:css.colorScheme,ink:getComputedStyle(el.querySelector(".dw-slot-label")).color,
                border:getComputedStyle(el,"::after").backgroundImage,
                shadow:css.boxShadow,tint:getComputedStyle(lens,"::before").backgroundColor,
                rim:getComputedStyle(lens,"::before").boxShadow,
              };
            }));
            values.match=panes.every(item=>JSON.stringify(item)===JSON.stringify(panes[0]));
            values.pair=panes.slice(0,2).map(({scheme,ink,tint})=>({scheme,ink,tint}));
            if(adjacent.includes(tone)){
              const a=await p.locator('[data-kind=grid]').first().boundingBox();
              const b=await p.locator('[data-kind=grid]').nth(1).boundingBox();
              await p.screenshot({path:join(out,"pair-"+tone+".png"),clip:{x:a.x-12,y:a.y-14,width:b.x+b.width-a.x+24,height:a.height+28}});
              if(baseline)assert.notEqual(panes[0].scheme,panes[1].scheme);
            }
            if(!baseline){
              assert(values.match,"all launchers and the dock need the same surface on "+tone);
              const schemes=await p.evaluate(()=>["grid","clock","agenda"].map(kind=>getComputedStyle(document.querySelector('[data-kind="'+kind+'"]')).colorScheme));
              assert.deepEqual(schemes,Array(3).fill(["daylight","reverse"].includes(tone)?"light":"dark"));
            }
          }
          await shot(key);
        }
      }
      if(!game){
        assert.equal(await root.locator(".dwa-row").count(),1);
        await root.getByRole("button",{name:"截止 4"}).click();
        assert.equal(await root.locator(".dwa-row").count(),4);
      }
      if(!baseline&&tone==="night"){
        const tools=await p.context().newCDPSession(p);
        await tools.send("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-transparency",value:"reduce"}]});
        await p.waitForFunction(()=>matchMedia("(prefers-reduced-transparency:reduce)").matches);
        values.reduced=await alpha(p,target);
        assert(values.reduced.every(percent=>percent>=99),key+" reduced transparency fallback: "+values.reduced);
        await tools.send("Emulation.setEmulatedMedia",{features:[]});
        await tools.detach();
      }
      await setDensity(67,"frosted");
      values.frosted=await alpha(p,target);
      console.log(key,values);
      if(!baseline){
        for(let i=0;i<target.length;i++){
          assert(values[48][i]+4<values[67][i]&&values[67][i]+15<values[100][i],key+" "+target[i]+" slider");
          assert(values[67][i]<=(game?64:i===2?60:51),key+" "+target[i]+" opacity");
        }
      }
    }
  }
  await writeFile(join(out,"alpha.json"),JSON.stringify(results,null,2));
  console.log("PASS composite opacity for both layouts, light, dark, split, unavailable sampler, density and material changes");
}
