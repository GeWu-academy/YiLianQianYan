import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";

// Inspect the real provider payload before any tool can run. No OS windows,
// credentials, browser requests or user data are needed for this regression.
export async function exerciseAppRouting({main,invoke,port,report}){
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,body)=>{
    const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method,headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body)});
    assert.ok(response.ok,path+" "+response.status);
    return response.headers.get("content-type")?.includes("event-stream")?response.text():response.json();
  };
  const seen=[];
  const model=createServer(async(req,res)=>{
    const chunks=[]; for await(const chunk of req)chunks.push(chunk);
    const {tools=[],messages}=JSON.parse(Buffer.concat(chunks));
    const names=tools.map(t=>t.function.name);
    const prior=messages.some(m=>m.role==="user"&&String(m.content).includes("英语语法"));
    const follow=String(messages.filter(m=>m.role==="user").at(-1)?.content).includes("改成 10 分钟");
    const first="复习时态 4 分钟，例句练习 12 分钟，纠错 4 分钟。";
    const retained=prior&&messages.some(m=>m.role==="assistant"&&String(m.content).includes(first));
    seen.push({count:names.length,app:names.includes("open_application"),tabs:names.includes("visible_browser_tabs"),prior,follow,retained});
    const content=follow&&retained?"复习时态 2 分钟，例句练习 6 分钟，纠错 2 分钟。":prior?first:"本次仅检查工具清单，未打开应用。";
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  model.listen(0,"127.0.0.1");await once(model,"listening");
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,provider:"openai",name:"routing-fixture",base_url:"http://127.0.0.1:"+model.address().port,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    if(process.argv.includes("--ui-regression")){
      // Only the temporary profile receives these appearance preferences.
      const go=async route=>{
        await invoke(main,"desktop_window_open",{route});
        await main.waitForURL(url=>url.pathname===route.split("?")[0]);
      };
      await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
      await go("/settings?section=appearance");
      const slider=main.getByRole("slider",{name:"界面字号"});
      await slider.press("Home");
      for(let i=0;i<5;i++)await slider.press("ArrowRight");
      assert.equal(await slider.inputValue(),"17");
      const compact=main.getByRole("radio",{name:"紧凑",exact:true});
      await compact.check();
      await main.reload({waitUntil:"domcontentloaded"});
      await compact.waitFor();
      assert(await compact.isChecked());
      assert.equal(await slider.inputValue(),"17");
      assert.equal(await main.locator("html").getAttribute("data-layout-density"),"compact");
      report.steps.push("布局密度改为紧凑，刷新后紧凑设置和 17px 字号都保留。");
      const {id}=await api("POST","conversations",{title:"打开应用工具"});
      await go("/chat/"+id);
      await main.getByRole("textbox",{name:"聊天输入"}).fill("打开 Windows 计算器");
      await main.getByRole("button",{name:"发送消息",exact:true}).click();
      await main.getByText("本次仅检查工具清单，未打开应用。",{exact:true}).first().waitFor();
      const summary=main.locator("details[aria-label='本轮工具范围'] > summary");
      if(!await summary.isVisible())await main.getByRole("button",{name:"执行与审批",exact:true}).first().click();
      await summary.click();
      await main.getByRole("searchbox",{name:"查找本轮工具"}).fill("打开应用");
      await main.locator("a[href*='tool=open_application']").first().click();
      const section=main.locator("section[aria-label='本轮使用条件']");
      await section.waitFor();
      const text=await section.innerText();
      assert.match(text,/本轮已提供/);
      assert.match(text,/审批/);
      assert.match(text,/设备权限/);
      assert.equal(seen.at(-1)?.app,true);
      assert.equal(seen.at(-1)?.tabs,false);
      report.steps.push("从真实聊天界面的执行轨迹搜索打开应用，工具目录显示本轮已提供、审批说明与设备权限。");
      return;
    }
    const results=report.routes=[];
    async function turn(mode,message,conversation){
      const {id}=conversation||await api("POST","conversations",{title:"工具选择与上下文"});
      const before=seen.length;
      const stream=await api("POST","chat",{conversation_id:id,message,workspace_mode:mode});
      const events=stream.split("\n").filter(line=>line.startsWith("data:")).map(line=>{try{return JSON.parse(line.slice(5))}catch{return null}});
      const route=events.find(ev=>ev?.event_type==="interaction_route"||ev?.type==="interaction_route");
      assert(seen.length>before,stream.slice(-200));
      const payload=seen.at(-1);
      results.push({mode,message,...payload,scope:route?.scope,agent:route?.agent_id,reportedApp:route?.available_tools?.includes("open_application"),reason:route?.unavailable_tool_reasons?.[mode==="chat"?"open_application":"visible_browser_tabs"]});
    }
    for(const mode of ["auto","work","chat"]){
      await turn(mode,"打开 Windows 计算器");
      await turn(mode,"请打开 Windows 计算器，不要修改任何文件");
    }
    const conversation=await api("POST","conversations",{title:"英语语法复习"});
    await turn("auto","给我一个 20 分钟的英语语法练习示例",conversation);
    await turn("auto","改成 10 分钟",conversation);
    assert(results.at(-1).follow&&results.at(-1).retained);
    assert.equal((await invoke(main,"native_browser_tabs")).length,0);
    for(const row of results.slice(0,6)){
      assert.equal(row.reportedApp,row.app);
      assert.equal(row.app,row.mode!=="chat",JSON.stringify(row));
      assert.equal(row.tabs,false,JSON.stringify(row));
      assert(row.reason,"missing reason for an excluded tool");
    }
    report.steps.push("实际模型请求中的工具范围与桌面应用意图相符，聊天模式保留限制。","第二轮保留英语语法原请求和上轮答案，使用模拟模型返回 2 + 6 + 2 分钟的改写。");
  }finally{model.closeAllConnections();model.close();}
}
