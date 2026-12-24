import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const title = "山海放映室";
const videoTitle = "山谷里的日出";
const gallery = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title>
<style>
body{margin:0;padding:5%;background:#f5f7fb;color:#193347;font:18px "Microsoft YaHei UI"}
main{display:flex;gap:20px}a{flex:1;text-decoration:none;color:inherit;font-weight:600}
i{display:block;aspect-ratio:16/9;border-radius:14px;margin-bottom:10px;
background:radial-gradient(circle at 68% 44%,#fff4ae 0 11%,transparent 11.5%),linear-gradient(#69b8d1,#ffd3a4 63%,#387980 64%,#124a4a)}
a+a i{background:linear-gradient(150deg,#cae2ee 38%,#91cac8 39% 57%,#2f736c 58%)}
input{font:inherit;border-radius:10px;border:1px solid #aec7cf;padding:10px;max-width:90%}
</style>
<input aria-label="搜索影片" placeholder="搜索影片"><h1>${title}</h1>
<main><a href="/video/1" title="${videoTitle}"><i></i>${videoTitle}</a>
<a href="/video/2" title="湖畔的风"><i></i>湖畔的风</a></main>
<p>每周两部自然短片</p><script>
document.querySelector("input").oninput=e=>document.querySelectorAll("a").forEach(a=>a.hidden=!a.title.includes(e.target.value));
</script></html>`;

// A real HTMLVideoElement with a silent local source. Report its independent
// playback clock to the fixture so changing the React label alone cannot pass.
const movie = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${videoTitle}</title>
<style>body{background:#102b35;margin:0;color:white;font:15px "Microsoft YaHei UI"}
h1{font-size:17px;padding:10px 14px;margin:0}video{display:block;width:100%;max-height:calc(100vh - 56px);background:#102b35}</style>
<h1>${videoTitle}</h1><video muted playsinline controls></video>
<script>
const canvas=document.createElement("canvas"),v=document.querySelector("video"),ctx=canvas.getContext("2d");
canvas.width=800;canvas.height=450;
const id=crypto.randomUUID();
function draw(){
 const t=performance.now()/1400;
 const sky=ctx.createLinearGradient(0,0,0,450);
 sky.addColorStop(0,"#64afc7");sky.addColorStop(.7,"#ffc29b");sky.addColorStop(1,"#ffad79");
 ctx.fillStyle=sky;ctx.fillRect(0,0,800,450);
 ctx.fillStyle="#fff2b3";ctx.beginPath();ctx.arc(525,210+50*Math.cos(t),53,0,2*Math.PI);ctx.fill();
 for(let k=0;k<3;k++){ctx.fillStyle=["#699c92","#2a6a72","#144656"][k];ctx.beginPath();ctx.moveTo(0,450);
 for(let x=0;x<=800;x+=4)ctx.lineTo(x,268+50*k+34*Math.sin(x/125+t*.5+k)+20*Math.cos(x/78+k));
 ctx.lineTo(800,450);ctx.fill()}
 ctx.fillStyle="white";ctx.font="bold 32px Microsoft YaHei UI";ctx.fillText("${videoTitle}",34,70);
}
draw();v.srcObject=canvas.captureStream(20);setInterval(draw,50);
let seq=0;
function sample(){
  const data=new URLSearchParams({id,seq:++seq,time:v.currentTime,paused:v.paused,audio:v.srcObject.getAudioTracks().length});
  fetch("/sample?"+data,{cache:"no-store"}).catch(()=>{});
}
for(const name of ["playing","pause","loadeddata"])v.addEventListener(name,sample);
setInterval(sample,180);
</script></html>`;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

function candidates(result) {
  const line = String(result).split("\n").find(s => s.startsWith("[{") && s.includes("/video/1"));
  if (!line) return [];
  try {
    const links=JSON.parse(line);
    return Array.isArray(links)?links:[];
  } catch {
    return [];
  }
}

export async function exerciseInlinePage({main, invoke, port, report, output, until, frontendProxy}) {
  if(process.argv.includes("--standard-font")){
    await main.evaluate(()=>localStorage.setItem("ylqy.theme",JSON.stringify({fontSize:18,layoutDensity:"standard",typeScaleVersion:2})));
    await main.reload({waitUntil:"domcontentloaded"});
  }
  const token = await invoke(main, "get_control_session_token");
  const api = async (method, path, body) => {
    const response = await fetch("http://127.0.0.1:" + port + "/api/" + path, {
      method, headers: {"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  };
  const log = report.inline = {visits:[], approvals:[], clocks:[], routes:[], replies:[], snapshots:[]};
  let sample;
  const site = createServer((req, res) => {
    const {pathname,searchParams:q}=new URL(req.url,"http://localhost");
    if (pathname === "/sample") {
      if (!sample || sample.id!==q.get("id") || sample.seq<Number(q.get("seq"))) {
        sample={id:q.get("id"),seq:Number(q.get("seq")),paused:q.get("paused")==="true",time:Number(q.get("time")),audio:Number(q.get("audio"))};
      }
      res.writeHead(204).end();
      return;
    }
    if (!["/gallery","/video/1","/video/2"].includes(pathname)) { res.writeHead(404).end(); return; }
    log.visits.push(pathname);
    res.writeHead(200,{"Content-Type":"text/html;charset=utf-8","Cache-Control":"no-store","X-Frame-Options":"DENY"});
    res.end(pathname==="/gallery"?gallery:movie);
  });
  const origin = await listen(site);
  frontendProxy.allowPreviewFixture(site);
  const prompts=["打开山海放映室网页","播放第一个视频"];
  const answers=["网页已准备好，可以直接浏览。","已准备好第一部短片，播放状态见下方网页。"];
  const calls=["inline-gallery","inline-movie"];
  const urls=[origin+"/gallery",origin+"/video/1"];
  const modes=["preview","play"];
  const model = createServer(async (req,res) => {
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const {messages}=JSON.parse(Buffer.concat(chunks));
    const user=messages.filter(m=>m.role==="user").at(-1);
    const step=JSON.stringify(user?.content??"").includes(prompts[1])?1:0;
    const previous=i=>messages.find(m=>m.role==="tool"&&m.tool_call_id===calls[i]);
    let delta;
    if(previous(step)){
      log.replies[step]=String(previous(step).content).slice(0,600);
      delta={content:answers[step]};
    } else {
      // Resolve the second target from the model's actual history. Never
      // synthesize a URL when the browser failed to return the first candidate.
      let url=urls[0];
      if(step===1){
        const links=candidates(previous(0)?.content);
        log.candidates=links.map(({index,title,url})=>({index,title,url}));
        url=links[0]?.url;
        if(url!==urls[1]||links[0]?.title!==videoTitle)delta={content:"未找到第一部短片"};
      }
      if(!delta)delta={tool_calls:[{index:0,id:calls[step],type:"function",function:{
        name:"open_url",arguments:JSON.stringify({mode:modes[step],url}),
      }}]};
    }
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  const modelOrigin=await listen(model);
  const onNavigation=frame=>{if(frame===main.mainFrame())log.routes.push(new URL(frame.url()).pathname);};
  try {
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"inline-fixture",
      base_url:modelOrigin,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    const {id}=await api("POST","conversations",{title:"对话内浏览和播放"});
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    await invoke(main,"desktop_window_open",{route:"/chat/"+id});
    await main.waitForURL("**/chat/"+id);
    const start=main.url();
    log.layout=await main.evaluate(()=>({density:document.documentElement.dataset.layoutDensity,fontSize:JSON.parse(localStorage.getItem("ylqy.theme")||"{}").fontSize}));
    main.on("framenavigated",onNavigation);
    const stay=()=>{
      assert.equal(main.url(),start);
      assert(!log.routes.includes("/browser"),"browser opened without the user's expand action");
    };
    const cards=main.locator(".wp-live");
    async function turn(i){
      await main.getByRole("textbox",{name:"聊天输入"}).fill(prompts[i]);
      await main.getByRole("button",{name:"发送消息",exact:true}).click();
      const pending=await until("approve "+modes[i],async()=>{
        const approvals=(await api("GET","approvals/pending")).approvals;
        return approvals.find(a=>a.conversation_id===id&&a.tool_call_id===calls[i]) || log.replies[i]&&"done" ||
          (i===1&&log.candidates?.[0]?.url!==urls[1]&&log.candidates&&"missing");
      });
      assert.notEqual(pending,"missing","no first video in previous tool result");
      if(pending!=="done"){
        assert.equal(pending.tool_name,"open_url");
        assert(JSON.stringify(pending).includes(urls[i]),"approval is for the local fixture");
        log.approvals.push(calls[i]);
        const allow=main.getByRole("button",{name:/允许此次工具操作|允许本次/}).first();
        if(!await allow.isVisible()){
          const toggle=main.getByRole("button",{name:"执行与审批",exact:true});
          if(await toggle.isVisible()&&await toggle.getAttribute("aria-pressed")!=="true")await toggle.click();
        }
        await allow.click();
      }
      await until("SSE reply "+modes[i],async()=>await main.getByText(answers[i],{exact:true}).first().isVisible());
      assert(!log.replies[i].includes("base64"));
      const {outputs}=await api("GET","conversations/"+id+"/outputs");
      const image=outputs.find(o=>o.tool_call_id===calls[i]&&o.source_tool==="open_url"&&o.status==="ready");
      assert(image?.resource_id,"expected stored preview for "+modes[i]);
      if(i)assert(outputs.some(o=>o.tool_call_id===calls[0]&&o.resource_id===log.snapshots[0].resourceId),
        "opening the second page must not remove the first snapshot");
      const response=await fetch("http://127.0.0.1:"+port+"/api/resources/"+image.resource_id+"/content",
        {headers:{"X-Yilian-Control-Session":token}});
      assert(response.ok);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(1,4).toString(),"PNG");
      assert(bytes.readUInt32BE(16)>=300 && bytes.readUInt32BE(20)>=150);
      log.snapshots.push({resourceId:image.resource_id,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
      await writeFile(join(output,modes[i]+"-snapshot.png"),bytes);
      await until("one live page",async()=>await cards.count()===1 && await cards.locator(".wp-viewport").isVisible());
      // The user should not need to scroll manually to start a new video.
      stay();
    }
    await turn(0);
    assert.deepEqual(log.visits,["/gallery"]);
    await until("interactive gallery",()=>cards.evaluate(c=>c.dataset.playback==="unavailable"));
    assert.equal(candidates(log.replies[0])[0]?.url,urls[1]);
    report.steps.push("真实网页结果留在对话内并返回有序的视频候选和本地截图");
    await turn(1);
    assert.deepEqual(log.visits,["/gallery","/video/1"]);
    log.status=await cards.evaluate(node=>({status:node.dataset.playback,text:node.innerText,width:node.clientWidth,height:node.clientHeight}));
    const state=playback=>cards.evaluate((node,value)=>node.dataset.playback===value,playback);
    const checkpoint=async (label,paused,after)=>{
      const mark=await until(label,()=>sample && sample.paused===paused && sample.seq>(after?.seq??0) &&
        (paused || sample.time>(after?.time??0)+.08) && sample);
      assert.equal(mark.audio,0);
      if(after)assert.equal(mark.id,after.id,"video document changed");
      log.clocks.push({label,...mark});
      return mark;
    };
    await until("playing in chat",()=>state("playing"));
    const started=await checkpoint("advancing",false);
    await cards.screenshot({path:join(output,"playing.png"),animations:"disabled"});
    await checkpoint("still playing",false,started);
    await cards.getByRole("button",{name:"暂停视频",exact:true}).click();
    await until("paused in chat",()=>state("paused"));
    const paused=await checkpoint("paused",true,started);
    await cards.screenshot({path:join(output,"paused.png"),animations:"disabled"});
    await cards.getByRole("button",{name:"继续播放",exact:true}).click();
    await until("resumed in chat",()=>state("playing"));
    const resumed=await checkpoint("resumed",false,paused);
    stay();
    log.stayedInChat=true;
    report.steps.push("第二轮从网页候选选择第一项，核实播放器时间推进、暂停、继续及路由保持");
    await cards.getByRole("button",{name:"展开网页",exact:true}).click();
    await until("expanded browser",async()=>new URL(main.url()).pathname==="/browser" &&
      (await invoke(main,"native_browser_tabs")).some(t=>t.url===urls[1]&&!t.loading));
    const atExpansion=sample;
    assert.equal(atExpansion.id,resumed.id);
    await checkpoint("same document after expansion",false,atExpansion);
    assert.deepEqual(log.visits,["/gallery","/video/1"]);
    report.steps.push("仅在点击展开网页后进入浏览器，原视频文档和播放进度保留");
  } finally {
    log.surfaces=await main.evaluate(()=>Array.from(document.querySelectorAll(".wp-live")).map(c=>{
      const el=c.querySelector(".wp-viewport"),box=el.getBoundingClientRect();
      return {state:c.dataset.playback,label:c.innerText,box:box.toJSON(),height:innerHeight,
        overlay:!!document.querySelector('[aria-modal="true"],[role="menu"]'),
        hits:[box.top+3,box.bottom-3].map(y=>document.elementFromPoint(box.x+3,y)?.className)};
    })).catch(()=>null);
    await main.screenshot({path:join(output,"last.png"),animations:"disabled"}).catch(()=>{});
    main.off("framenavigated",onNavigation);
    log.lastSample=sample;
    for(const server of [model,site]) { server.closeAllConnections(); server.close(); }
  }
}
