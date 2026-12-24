import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";

// Run only inside desktop-widget-release's disposable, isolated WebView2.
// The test document reports fixed flags, never a page, response body or URL.
function fixture(api, blocked, pools) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>网页资源连通性</title>
<body><p>正在检查公开静态资源与跨域请求。</p><script>
const options={credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer"};
const timed=()=>({...options,signal:AbortSignal.timeout(13000)});
async function local(url, expected){
  const r=await fetch(url,timed());
  return r.ok && (await r.text())===expected;
}
async function transport(url,redirect="follow"){
  // HEAD only. No login script, challenge or QR flow is executed. Opaque
  // responses prove transport, not HTTP status or successful authentication.
  const r=await fetch(url,{...timed(),method:"HEAD",mode:"no-cors",redirect});
  return r.type==="opaque";
}
async function publicImage(){
  const r=await fetch("https://i0.hdslb.com/bfs/static/jinkela/long/images/512.png",timed());
  if(!r.ok||r.type!=="cors"||!r.headers.get("content-type")?.startsWith("image/png"))return false;
  const image=await createImageBitmap(await r.blob());
  const decoded=image.width>0&&image.height>0;
  image.close();
  return decoded;
}
async function check(){
  // Hold only fixture downloads open, never multiply the public requests.
  const pools=${JSON.stringify(pools)};
  const pause=new AbortController();
  const jobs=pools.flatMap(origin=>Array.from({length:6},(_,i)=>
    fetch(origin+"/hold/"+i,{...options,signal:pause.signal}).then(r=>r.text()).catch(()=>{})));
  if(jobs.length)await new Promise(resolve=>setTimeout(resolve,2500));
  return Promise.allSettled([
  local("/same","same-origin"),
  local(${JSON.stringify(api+"/cross")},"cross-origin"),
  local(${JSON.stringify(blocked+"/negative")},"unexpected"),
  transport("https://passport.bilibili.com/favicon.ico"),
  transport("https://api.bilibili.com/favicon.ico"),
  publicImage(),
  // The previous check used an invalid combination. Demonstrate locally
  // that no request is emitted, then compare with a valid anonymous HEAD.
  transport(${JSON.stringify(api+"/manual")},"manual"),
  transport(${JSON.stringify(api+"/follow")}),
]).then(values=>{
  const flags=values.map(r=>r.status==="fulfilled"?(r.value===true?"1":"0"):
    r.reason?.name==="TypeError"?"T":r.reason?.name==="TimeoutError"?"D":"E").join("");
  pause.abort();return fetch("/result/"+flags,options);
});
}
check();
</script></body></html>`;
}

export async function exerciseBrowserResources({main,invoke,report,until,frontendProxy}) {
  const servers=[];
  const stress=process.argv.includes("--busy-page");
  const held=new Set();
  const listen=async handler=>{
    const server=createServer(handler);
    servers.push(server);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    return "http://127.0.0.1:"+server.address().port;
  };
  const counters=report.browserResources={sameOriginHits:0,crossOriginHits:0,blockedOriginHits:0,manualHeadHits:0,followHeadHits:0};
  const textHeaders={"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Access-Control-Allow-Origin":"*"};
  const execute=(action,payload={},tab)=>invoke(main,"native_browser_execute",{request:{
    operation_id:randomUUID(),action,owner:null,payload,
    target:tab?{session_id:tab.session_id,tab_id:tab.tab_id,navigation_id:tab.navigation_id}:null,
  }});
  let active;
  try {
    const api=await listen((req,res)=>{
      if(req.method==="HEAD"&&req.url==="/manual")counters.manualHeadHits++;
      if(req.method==="HEAD"&&req.url==="/follow")counters.followHeadHits++;
      if(req.url==="/cross"){
        counters.crossOriginHits++;
        res.writeHead(200,textHeaders).end("cross-origin");
      }else res.writeHead(200,textHeaders).end("first local origin");
    });
    const blocked=await listen((req,res)=>{
      counters.blockedOriginHits++;
      res.writeHead(200,textHeaders).end("unexpected");
    });
    const pools=[];
    if(stress)for(let i=0;i<6;i++)pools.push(await listen((req,res)=>{
      if(!req.url.startsWith("/hold/")){res.writeHead(200,textHeaders).end("fixture");return;}
      held.add(res);
      counters.inFlight=Math.max(counters.inFlight||0,held.size);
      res.on("close",()=>held.delete(res));
      res.writeHead(200,{...textHeaders,"Content-Length":65536});res.write("a".repeat(2048));
      const expiry=setTimeout(()=>res.destroy(),14500);
      res.on("close",()=>clearTimeout(expiry));
    }));
    let result;
    const site=await listen((req,res)=>{
      if(req.url==="/check"){
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}).end(fixture(api,blocked,pools));
      }else if(req.url==="/same"){
        counters.sameOriginHits++;
        res.writeHead(200,textHeaders).end("same-origin");
      }else if(/^\/result\/[01TDE]{8}$/.test(req.url)){

        result=[...req.url.slice(-8)];
        res.writeHead(204).end();
      }else res.writeHead(404).end();
    });
    frontendProxy.allowPreviewFixture(servers.at(-1));
    await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
    await invoke(main,"desktop_window_open",{route:"/browser"});
    await main.waitForURL(url=>url.pathname==="/browser");
    if(process.argv.includes("--public-login-landing")){
      // Public page only, in a disposable anonymous profile. Read only flags
      // computed from visible labels. No screen capture, input or login action.
      const page=await execute("open",{url:"https://passport.bilibili.com/login",ephemeral:true});
      assert.equal(page.state,"verified");
      active=page.data.tab;
      assert.equal(active.ephemeral,true);
      let readySince=0;
      const flags=await until("anonymous sign-in interface",async()=>{
        if(readySince)await new Promise(resolve=>setTimeout(resolve,750));
        const tab=(await invoke(main,"native_browser_tabs")).find(t=>t.tab_id===active.tab_id&&!t.loading);
        if(!tab)return;
        const state=await main.evaluate(async target=>{
          const reply=await window.__TAURI_INTERNALS__.invoke("native_browser_execute",{request:{
            operation_id:crypto.randomUUID(),action:"observe",owner:null,payload:{},target}});
          const labels=reply.data?.observation?.text||"";
          return {scan:/扫码登录|扫描二维码|客户端扫码|二维码登录/.test(labels),
            login:/密码登录|短信登录|短信验证/.test(labels),
            failed:/Failed to fetch|二维码已过期|网络异常|加载失败/i.test(labels)};
        },{session_id:tab.session_id,tab_id:tab.tab_id,navigation_id:tab.navigation_id});
        report.landing=state;
        if(!state.login||!state.scan||state.failed){readySince=0;return false;}
        readySince||=Date.now();
        report.stableMs=Date.now()-readySince;
        return report.stableMs>=5000&&state;
      });
      assert(flags.login&&flags.scan);
      report.steps.push("B 站匿名登录页已出现扫码登录和密码或短信登录的可见文字，未输入凭据，未读取二维码或扫码。");
      return;
    }
    // Authorize each loopback origin via normal manual navigation in the same
    // tab. No website can grant itself access to the third local server.
    const open=await execute("open",{url:api+"/start",ephemeral:true});
    assert.equal(open.state,"verified","isolated tab did not open");
    active=open.data.tab;
    assert.equal(active.ephemeral,true);
    for(const root of pools){
      const nav=await execute("navigate",{url:root+"/ready"},active);
      assert.equal(nav.state,"verified");
      active=await until("fixture origin ready",async()=>(await invoke(main,"native_browser_tabs")).find(t=>t.tab_id===active.tab_id&&!t.loading&&t.url===root+"/ready"));
    }
    const next=await execute("navigate",{url:site+"/check"},active);
    assert.equal(next.state,"verified","fixture navigation failed");
    const flags=await until("WebView2 resource results",()=>result);
    const labels=["same","cross","negative","passportTransport","apiTransport","iconDecoded","manualHead","followHead"];
    const status={1:"ok",0:"unexpected-response",T:"TypeError",D:"timeout",E:"other-error"};
    counters.status=Object.fromEntries(labels.map((key,i)=>[key,status[flags[i]]]));
    const [same,cross,negative,passportTransport,apiTransport,iconDecoded]=flags.map(flag=>flag==="1");
    Object.assign(counters,{same,cross,negative,passportTransport,apiTransport,iconDecoded});
    assert(same&&cross&&counters.sameOriginHits>0&&counters.crossOriginHits>0,"local cross-origin fetch failed");
    assert.equal(counters.blockedOriginHits,0,"unapproved local server received a request");
    assert.equal(negative,false);
    assert.equal(counters.status.manualHead,"TypeError");
    assert.equal(counters.manualHeadHits,0);
    assert.equal(counters.status.followHead,"ok");
    assert.equal(counters.followHeadHits,1);
    report.steps.push("用本地对照证实 no-cors 搭配 manual 在发包前失败，同一跨域主机使用 follow 后可达。");
    report.steps.push("临时网页同源和已授权跨域请求成功，未授权的本机服务未收到请求。");
    if(stress)assert.equal(counters.inFlight,36,"not all fixture requests stayed open");
    assert(iconDecoded,"public site icon failed to load or decode");
    assert(passportTransport&&apiTransport,"anonymous public host transport failed");
    report.steps.push("B 站静态图标跨域读取及解码成功，登录域和接口域收到匿名 HEAD 响应。未请求二维码，未登录。");
  } finally {
    if(active){
      const tabs=await invoke(main,"native_browser_tabs").catch(()=>[]);
      const tab=tabs.find(t=>t.tab_id===active.tab_id&&t.session_id===active.session_id);
      if(tab)await execute("close",{},tab).catch(()=>{});
    }
    for(const socket of held)socket.destroy();
    for(const server of servers){
      server.closeAllConnections();
      server.close();
    }
  }
}
