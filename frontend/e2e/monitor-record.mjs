import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";

// Optional recording of this isolated browser tab only, excluding device metadata dialogs.
export async function captureDashboard({page,chart,click,evidenceDir}){
  const root=join(evidenceDir,"motion");
  await mkdir(root);
  await click("1 分钟");
  await page.mouse.move(3,3);
  await page.waitForTimeout(16500);
  const data=await page.context().newCDPSession(page);
  const frames=[],writes=[];
  data.on("Page.screencastFrame",event=>{
    void data.send("Page.screencastFrameAck",{sessionId:event.sessionId}).catch(()=>{});
    const time=event.metadata.timestamp;
    if(frames.length&&time-frames.at(-1).time<1/26)return;
    const name=String(frames.length).padStart(5,"0")+".jpg";
    frames.push({name,time});
    writes.push(writeFile(join(root,name),Buffer.from(event.data,"base64")));
  });
  await data.send("Page.startScreencast",{format:"jpeg",quality:94,maxWidth:1440,maxHeight:1080,everyNthFrame:1});
  await page.waitForTimeout(4200);
  const box=await chart.boundingBox();
  for(let n=0;n<=28;n++){
    await page.mouse.move(box.x+box.width*(.13+.026*n),box.y+box.height*.55);
    await page.waitForTimeout(90);
  }
  await page.mouse.move(5,5);
  await page.waitForTimeout(1300);
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"no-preference"});
  await page.waitForTimeout(1800);
  await page.locator(".md-bar-grid button").nth(4).hover();
  await page.waitForTimeout(1400);
  await page.locator(".md-models button").first().hover();
  await page.waitForTimeout(1700);
  await page.mouse.move(5,5);
  await page.waitForTimeout(1100);
  await data.send("Page.stopScreencast");
  await Promise.all(writes);
  await writeFile(join(root,"frames.json"),JSON.stringify(frames));
  await data.detach();
  await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
  await page.waitForTimeout(900);
}
