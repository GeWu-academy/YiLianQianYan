import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";

const html=`<!doctype html><html lang="zh-CN"><meta charset=utf-8><title>山野手记 · 城市与自然</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fcfaf3;color:#183d34;font:18px "Microsoft YaHei UI"}header,nav,section{display:flex;align-items:center;justify-content:space-between}header{padding:23px 48px}nav{gap:42px;font-size:15px}
main{height:357px;position:relative;isolation:isolate;overflow:hidden;background:linear-gradient(#1347480d,#1761561a),radial-gradient(circle at 78% 38%,#ffebaa 0 57px,transparent 58px),linear-gradient(#74c6c8,#fff2bc 69%);padding:51px 48px}
main:before,main:after{content:"";position:absolute;inset:0;clip-path:polygon(0 62%,12% 75%,27% 71%,39% 73%,62% 44%,73% 57%,91% 29%,100% 38%,100% 100%,0 100%);background:#479b88;z-index:-1}
main:after{clip-path:polygon(0 83%,20% 92%,43% 78%,61% 86%,84% 64%,100% 58%,100% 100%,0 100%);background:#195e55}
h1{font:700 46px SimSun;margin:15px 0}main p{margin:8px 0 26px}a{background:#174337;color:white;border-radius:30px;padding:11px 24px;font-size:15px}section{gap:22px;padding:28px 48px}article{flex:1;font-size:19px;font-weight:bold}i{display:block;height:108px;margin-bottom:13px;border-radius:12px;background:linear-gradient(27deg,#184d4d 35%,#77b3a3 36% 52%,#c9e4dd 53%)}article:nth-child(2) i{background:radial-gradient(circle at 62% 40%,#ffebac 0 22px,transparent 23px),linear-gradient(#ec957a,#ffd99f 60%,#847578 61%)}article:last-child i{background:linear-gradient(155deg,#b4d1ba 40%,#579d79 41% 54%,#236955 55%)}</style>
<header><b>◎　山野手记</b><nav>首页　 旅行路线　 城市故事　 关于我们</nav></header>
<main>WEEKEND JOURNAL<h1>去山里，过一个周末。</h1><p>沿着湖畔小径，发现生活的另一面。</p><a>探索路线　↗</a></main>
<section><article><i></i>山谷里的清晨</article><article><i></i>追一场橘色日落</article><article><i></i>穿过夏天的森林</article></section></html>`;

export async function exerciseChatPreview({main,invoke,port,report,output,until,frontendProxy}){
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,body)=>{
    const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body)});
    if(!response.ok)throw new Error(path+" "+response.status+" "+(await response.text()).slice(0,160));
    return response.headers.get("content-type")?.includes("event-stream")?response.text():response.json();
  };
  let visits=0;
  const empty=process.argv.includes("--blank-preview");
  const refuse=process.argv.includes("--decline-preview");
  const site=createServer((req,res)=>{
    if(req.url.startsWith("/weekend"))visits++;
    res.writeHead(200,{"Content-Type":"text/html;charset=utf-8","X-Frame-Options":"DENY","Cache-Control":"no-store"});res.end(empty?"<!doctype html><title>Empty page</title><body></body>":html);
  });
  site.listen(0,"127.0.0.1");await once(site,"listening");
  frontendProxy.allowPreviewFixture(site);
  const url="http://127.0.0.1:"+site.address().port+"/weekend?city=chengdu";
  const publicX=process.argv.includes("--public-x");
  const target=publicX?"https://x.com/":url;
  const model=createServer(async(req,res)=>{
    const chunks=[]; for await(const chunk of req)chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));
    const result=payload.messages.find(m=>m.tool_call_id==="web-open-test"&&m.role==="tool");
    const delta=result?{content:empty?"这个网站暂时无法生成画面，可以点击链接进入。":
      "网页预览已准备好，点击下方卡片就能进入。"}:
      {tool_calls:[{index:0,id:"web-open-test",type:"function",function:{name:"open_url",arguments:JSON.stringify({url:target})}}]};
    report.modelCalls=(report.modelCalls??0)+1;
    if(result)report.toolResult=String(result.content).slice(0,260);
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:result?"stop":"tool_calls"}]})+"\n\ndata: [DONE]\n\n");
  });
  model.listen(0,"127.0.0.1");await once(model,"listening");
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"preview-fixture",base_url:"http://127.0.0.1:"+model.address().port,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    const {id}=await api("POST","conversations",{title:"网页预览"});
    const route="/chat/"+id;
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    await invoke(main,"desktop_window_open",{route});
    await main.waitForURL("**"+route);
    const start=main.url();
    const changed=[];
    main.on("framenavigated",frame=>{if(frame===main.mainFrame())changed.push(new URL(frame.url()).pathname);});
    const prompt=publicX?"打开推特呢":"打开山野手记网站";
    const streaming=process.argv.includes("--chat-stream");
    let run="";
    if(streaming) {
      await main.getByRole("textbox",{name:"聊天输入"}).fill(prompt);
      await main.getByRole("button",{name:"发送消息",exact:true}).click();
      await until("chat browser approval",async()=> (await api("GET","approvals/pending")).approvals.some(a=>a.conversation_id===id)||report.modelCalls>=2);
    } else run=await api("POST","chat",{conversation_id:id,message:prompt,workspace_mode:"work"});
    const pending=(await api("GET","approvals/pending")).approvals.filter(a=>a.conversation_id===id);
    report.approvals=pending.map(a=>a.tool_name);
    if(refuse)assert.equal(pending.length,1);
    if(pending.length){
      assert.equal(pending.length,1);assert.equal(pending[0].tool_name,"open_url");
      assert(JSON.stringify(pending[0]).includes(target));
      if(refuse){
        await api("POST","approvals/"+pending[0].approval_id+"/reject",{conversation_id:id});
        assert.equal(visits,0);
        assert.equal((await invoke(main,"native_browser_tabs")).length,0);
        assert.equal(main.url(),start);
        assert.equal((await api("GET","conversations/"+id+"/outputs")).outputs.length,0);
        report.steps.push("Declining the URL approval makes no website request, creates no thumbnail and keeps the chat selected.");
        return;
      }
      if(streaming) {
        const allow=main.getByRole("button",{name:/允许此次工具操作|允许本次/}).first();
        if(!await allow.isVisible()) {
          const panel=main.getByRole("button",{name:"执行与审批",exact:true});
          if(await panel.isVisible()&&await panel.getAttribute("aria-pressed")!=="true")await panel.click();
        }
        await allow.click();
      } else await api("POST","approvals/"+pending[0].approval_id+"/approve",{conversation_id:id});
    }
    if(streaming){
      await until("inline preview after streaming",async()=>await main.locator(".wp-live").count()>0);
      await main.getByText("网页预览已准备好，点击下方卡片就能进入。",{exact:true}).first().waitFor();
      await main.locator(".wp-live").first().screenshot({path:join(output,"streamed-preview.png"),animations:"disabled"});
    }
    report.stayedInChat=main.url()===start&&!changed.includes("/browser");
    assert(report.stayedInChat);
    const {outputs}=await api("GET","conversations/"+id+"/outputs");
    const image=outputs.find(o=>o.source_tool==="open_url");
    report.outputs=outputs.map(o=>[o.source_tool,o.status,o.title]);
    if(empty){
      assert(!image);
      assert(report.toolResult.includes("网页预览暂不可用"));
      assert(!report.toolResult.includes("目标窗口未能显示在桌面前台"));
      assert.equal((await invoke(main,"native_browser_tabs")).length,0);
      await main.reload({waitUntil:"domcontentloaded"});
      const link=main.getByRole("button",{name:"进入网页 "+new URL(target).host,exact:true});
      await link.waitFor();
      assert.equal(await link.locator("img").count(),0);
      await link.screenshot({path:join(output,"link-only.png"),animations:"disabled"});
      assert.equal(visits,1);
      report.steps.push("Unavailable page shows a link instead of a fake screenshot. No browser navigation or retry.");
      assert.deepEqual(await invoke(main,"native_browser_unknown"),[]);
      const fresh=await invoke(main,"native_browser_execute",{request:{operation_id:"new-after-blank",action:"open",target:null,owner:null,payload:{url:url.replace("/weekend","/other"),ephemeral:true}}});
      assert.equal(fresh.state,"verified");
      assert(!JSON.stringify(fresh).includes("unknown_requires_review"));
      report.steps.push("An unrelated new tab opens after a failed preview without waiving review for other actions.");
      return;
    }
    if(!image){
      report.timeline=String(run).slice(-450);
      report.results=(await api("GET","conversations/"+id)).messages.filter(m=>m.role==="tool").map(m=>m.content.slice(0,210));
      throw new Error("Missing preview output");
    }
    assert.equal(image.tool_call_id,"web-open-test");
    assert.equal(image.status,"ready");
    const resource=await fetch("http://127.0.0.1:"+port+"/api/resources/"+image.resource_id+"/content",{headers:{"X-Yilian-Control-Session":token}});
    if(resource.ok)await writeFile(join(output,"page.png"),Buffer.from(await resource.arrayBuffer()));
    assert(!report.toolResult?.includes("base64"));
    assert.equal((await invoke(main,"native_browser_tabs")).length,0);
    await main.reload({waitUntil:"domcontentloaded"});
    const mounted=main.locator(".wp-live");
    await mounted.waitFor();
    report.hosts=main.context().pages().map(p=>new URL(p.url()).hostname);
    await mounted.scrollIntoViewIfNeeded();
    await until("mounted live page",async()=>mounted.evaluate(node=>node.dataset.playback!=="ready"&&node.dataset.playback!=="hidden"));
    await mounted.screenshot({path:join(output,"inline.png"),animations:"disabled"});
    if(publicX){
      assert.equal(main.url(),start);
      assert.match(await mounted.locator(".wp-address").innerText(),/x\.com/);
      await main.waitForTimeout(3500);
      report.title=await mounted.locator(".wp-address b").getAttribute("title");
      report.steps.push("X anonymous public page rendered in the inline WebView without a route change.");
      return;
    }
    await mounted.getByRole("button",{name:"关闭网页",exact:true}).click();
    const card=main.getByRole("button",{name:"进入网页 "+new URL(target).host,exact:true});
    await card.waitFor();
    await until("loaded thumbnail",()=>card.locator("img").evaluate(img=>img.complete&&img.naturalWidth>300));
    assert.equal(await card.count(),1);
    await card.screenshot({path:join(output,"web-card.png"),animations:"disabled"});
    await main.locator(".conversation-message-stack-assistant").last().screenshot({path:join(output,"web-reply.png"),animations:"disabled"});
    report.steps.push("Stays in the conversation. A saved webpage thumbnail reappears after reload.");
    assert.equal(visits,1);
    await card.focus();
    assert(await card.evaluate(el=>document.activeElement===el));
    if(streaming)await card.press("Enter");else await card.click();
    await main.waitForURL("**/browser?*");
    await until("clicked target",async()=>(await invoke(main,"native_browser_tabs")).some(t=>t.url===target&&!t.loading));
    assert.equal(visits,2);
    report.steps.push("Click opens the exact URL in the built-in browser, including its query.");
  }finally{
    report.surface=await main.evaluate(()=>[...document.querySelectorAll(".wp-live")].map(c=>{
      const node=c.querySelector(".wp-viewport"),r=node.getBoundingClientRect();
      return {state:c.dataset.playback,html:c.innerText.slice(0,120),box:r.toJSON(),visible:document.visibilityState,width:innerWidth,height:innerHeight,
        overlays:[...document.querySelectorAll('[aria-modal="true"],[role="menu"]')].map(e=>e.className),
        hit:[r.top+3,r.bottom-3].map(y=>document.elementFromPoint(r.left+3,y)?.className)};
    })).catch(()=>[]);
    await main.screenshot({path:join(output,"last.png")}).catch(()=>{});
    report.visits=visits;
    for(const server of [model,site]){server.closeAllConnections();server.close();}
  }
}
