// Inspect an actual model-authored page in a disposable frame. Only the
// exercise's inputs are fixed. The expected values are fitted independently.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {join} from "node:path";
const [source,mode,projection="#pred4",error="#mae"]=process.argv.slice(2);
const executablePath=[process.env.YILIAN_UI_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
const browser=await chromium.launch({executablePath,headless:true,args:["--mute-audio","--disable-background-networking"]});
const evidence={mode,samples:[],errors:[]};
function expected(last){
  const ys=[50,60,70,80,last],mean=ys.reduce((a,b)=>a+b,0)/ys.length;
  const slope=ys.reduce((a,y,i)=>a+(i-2)*(y-mean),0)/10;
  const residual=ys.map((y,i)=>y-mean-(i-2)*slope);
  return {prediction:mean+slope,mae:residual.reduce((a,r)=>a+Math.abs(r),0)/5};
}
try{
  const page=await browser.newPage({viewport:{width:780,height:800},offline:true,acceptDownloads:false});
  page.on("pageerror",e=>evidence.errors.push(e.message));
  await page.route("**/*",r=>r.abort());
  const host="https://lesson.invalid/";
  await page.route(host,r=>r.fulfill({contentType:"text/html",body:'<!doctype html><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" width=760 height=720></iframe>'}),{times:1});
  await page.goto(host);
  for(const step of ["adjust","revision"]){
    const html=await readFile(join(source,mode+"-"+step+".html"),"utf8");
    await page.locator("iframe").evaluate((el,html)=>new Promise(resolve=>{
      el.onload=()=>resolve(true);
      el.srcdoc='<meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'none\';script-src \'unsafe-inline\';style-src \'unsafe-inline\';img-src data: blob:;base-uri \'none\';form-action \'none\'">'+html;
    }),html);
    const f=page.frameLocator("iframe"), slider=f.locator("input[type=range]").first();
    const field=async name=>{
      const target=f.locator(name).first();
      await target.waitFor({state:"visible",timeout:2400});
      return target.innerText();
    };
    const records={step,rows:[]};
    evidence.samples.push(records);
    const observe=async v=>{
      await page.waitForTimeout(60);
      const row={v,expected:expected(v),prediction:await field(projection)};
      records.rows.push(row);
      if(step==="revision")row.mae=await field(error);
      for(const key of step==="revision"?["prediction","mae"]:["prediction"]){
        const nums=(row[key].match(/-?\d+(?:\.\d+)?/g)??[]).map(Number);
        assert(nums.some(n=>Math.abs(n-row.expected[key])<=0.051),JSON.stringify(row));
      }
    };
    assert.equal(await slider.inputValue(),"90");
    await observe(90);
    for(const n of [40,45,52,60,72,89,91,100,60]){
      await slider.fill(String(n));
      assert.equal(await slider.inputValue(),String(n));
      await observe(n);
    }
    if(step==="revision"){
      await f.getByRole("button",{name:/重置|恢复/}).first().click({timeout:2000});
      await page.waitForTimeout(150);
      records.reset=await slider.inputValue();
      assert.equal(records.reset,"90");
      await observe(90);
    }
  }
  assert.deepEqual(evidence.errors,[]);
  evidence.ok=true;
}finally{
  await browser.close();
  await writeFile(join(source,"numbers.json"),JSON.stringify(evidence,null,2));
}
console.log(mode, evidence.samples.map(s=>s.rows.length),"reset",evidence.samples[1].reset);
