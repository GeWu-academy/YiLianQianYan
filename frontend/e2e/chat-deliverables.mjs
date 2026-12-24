// A loopback model only proposes tool calls. The native app performs all
// verification, persistence and rendering in a disposable Windows profile.
import {once} from "node:events";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import assert from "node:assert/strict";

export async function exerciseDeliverables({main,invoke,port,report,until,output}){
  assert(report.desktopName.startsWith("YiLianWorkbenchQA-"));
  const token=await invoke(main,"get_control_session_token");
  const api=async(method,path,value)=>{
    const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{method,
      headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:value===undefined?undefined:JSON.stringify(value)});
    if(!response.ok)throw Error(path+" HTTP "+response.status);
    return response.headers.get("content-type")?.includes("text/event-stream")?response.text():response.json();
  };
  const logs=report.documents=[];
  const lesson=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>十分钟语法练习</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f5fc;color:#1b2342;font:16px/1.65 "Segoe UI","Microsoft YaHei",sans-serif}main{width:min(760px,94%);margin:4vh auto;padding:clamp(18px,4vw,38px);background:white;border-radius:22px;box-shadow:0 16px 55px #34447410}small{color:#6554b3;font-weight:650;letter-spacing:.07em}h1{font-size:clamp(23px,4vw,32px);margin:8px 0 18px}p{margin:8px 0}section{display:grid;grid-template-columns:1fr 3fr 1fr;gap:5px;font-size:14px;line-height:1.5;text-align:center}section span{background:#e2e8ff;border-radius:9px;padding:9px 0}section span:nth-child(2){background:#e5dffe}section span:last-child{background:#d7f4ef}h2{font-weight:600;margin:28px 0 3px;font-size:17px}strong{display:block;margin:10px 0;font-size:clamp(18px,3vw,23px)}button{font:inherit;cursor:pointer;background:#624bc4;color:white;border:0;border-radius:9px;padding:8px 20px;margin:12px 0}button:hover{background:#46368f}button:focus-visible{outline:3px solid #ad95ff;outline-offset:3px}aside{background:#ecf8f4;color:#175447;border-radius:11px;padding:12px 17px;border-left:4px solid #3da68a}
</style><main><small>忆涟千言　/　随堂练习　01</small><h1>十分钟，弄懂现在完成时</h1>
<section><span>回顾 2 分</span><span>练习 6 分钟</span><span>回想 2 分</span></section>
<h2>先想一想，动作从过去一直持续到现在，该怎么说？</h2>
<strong>I ___ here since 2022.</strong>
<p>A. lived　　B. have lived　　C. live</p>
<button aria-controls="answer" aria-expanded="false" onclick="const a=document.getElementById('answer');a.hidden=!a.hidden;this.setAttribute('aria-expanded',String(!a.hidden));this.textContent=a.hidden?'查看解析':'收起解析'">查看解析</button>
<aside hidden id="answer"><b>B. have lived</b><p>从 2022 年住到现在，用现在完成时。since 后接起点。换成一段时长时，用 for，例如 for three years。</p></aside>
<h2>最后两分钟</h2><p>收起解析，用自己的经历各写一句带 since 和 for 的话。</p></main></html>`;
  const cases=[
    ["auto","请生成一份 Word 文档，含标题和表格。","docx","## 十分钟，弄懂现在完成时\n从过去持续到现在，用 have 或 has 加过去分词。\n|环节|时间|练习内容|\n|---|---|---|\n|回顾|2 分钟|区分起点 since 和时长 for|\n|练习|6 分钟|补全例句，再改写成疑问句|\n|回想|2 分钟|不看答案，写两个自己的例句|\n## 试一试\nI ___ here since 2022.\nA. lived      B. have lived      C. live\n## 解析\n选 B。I have lived here since 2022. 表示从 2022 年一直住到现在。"],
    ["work","制作一个交互式网页，点按钮查看语法解析。","html",lesson],
  ];
  let active;
  const local=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));
    if(++active.requests>3){res.writeHead(429).end();return;}
    active.tools=(body.tools??[]).map(t=>t.function.name);
    const previous=body.messages.find(m=>m.role==="tool"&&m.tool_call_id===active.call);
    if(previous)active.receipt=previous.content;
    const delta=active.memory?{content:"收到。"}:previous?{content:"附件已准备好。"}:{tool_calls:[{index:0,id:active.call,type:"function",
      function:{name:"create_document",arguments:JSON.stringify(active.args)}}]};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const event={choices:[{index:0,delta,finish_reason:previous||active.memory?"stop":"tool_calls"}]};
    const usage={choices:[],usage:{prompt_tokens:42,completion_tokens:20,total_tokens:62}};
    res.end("data: "+JSON.stringify(event)+"\n\ndata: "+JSON.stringify(usage)+"\n\ndata: [DONE]\n\n");
  });
  local.listen(0,"127.0.0.1");await once(local,"listening");
  try{
    const settings=await api("GET","settings");
    await api("PUT","settings",{...settings,model:{...settings.model,name:"file-fixture",provider:"openai",
      base_url:"http://127.0.0.1:"+local.address().port,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    if(process.argv.includes("--recent-memory")){
      const memories=async()=>api("GET","memories/library");
      const candidates=async()=>(await api("GET","memories/candidates?offset=0")).entries;
      const extract=async()=>(await api("POST","memories/extract",{mode:"recent"})).candidate_ids;
      const turn=async(message)=>{
        active={requests:0,memory:true};
        const {id}=await api("POST","conversations",{title:"隔离记忆验收"});
        await api("POST","chat",{conversation_id:id,workspace_mode:"auto",message});
        const history=await api("GET","conversations/"+id);
        assert(history.messages.some(m=>m.role==="assistant"&&m.content));
        return id;
      };
      const proof=report.memory={};
      await turn("我喜欢简短回答");
      assert(!(await memories()).some(m=>m.content.includes("简短")));
      await turn("我喜欢简短回答");
      proof.repeated=(await memories()).filter(m=>m.content.includes("简短")).length;
      await turn("这次临时用橙色，不要记住。");
      const id=await turn("我喜欢树莓色的封面");
      const ids=await extract();
      const choices=await candidates();
      proof.choices=choices.map(c=>c.content);
      assert(!proof.choices.some(t=>t.includes("橙色")));
      const one=choices.find(c=>c.content.includes("树莓色"));
      assert(one&&ids.includes(one.id)&&one.recent.sources.some(s=>s.conversation_id===id));
      proof.evidence=true;
      assert(!(await memories()).some(m=>m.content.includes("树莓色")));
      const saved=await api("POST","memories/candidates/"+one.id+"/accept",{content:one.content,category:one.category,scope:one.recent.scope});
      const record=await api("GET","memories/"+saved.id);
      assert.equal(record.content,one.content);
      assert.equal((await memories()).filter(m=>m.id===saved.id).length,1);
      proof.persisted=true;
      await extract();
      assert(!(await candidates()).some(c=>c.content.includes("树莓色")));
      proof.deduplicated=true;
      assert.equal(proof.repeated,1);
      report.steps.push("隔离会话中重复偏好自动提炼、临时内容排除、主动整理及人工确认后回读去重。");
      return;
    }
    for(const [mode,message,format,content] of cases){
      const sourceTitle=format==="docx"?"十分钟语法练习.TXT":"十分钟语法练习.docx";
      active={mode,format,call:"create-test-"+format,requests:0,args:{format,content,title:sourceTitle}};
      logs.push(active);
      const {id}=await api("POST","conversations",{title:"文档验收"});
      await api("POST","chat",{conversation_id:id,workspace_mode:mode,message});
      const pending=(await api("GET","approvals/pending")).approvals.find(a=>a.conversation_id===id);
      if(pending){
        assert.equal(pending.tool_name,"create_document");
        assert.equal(pending.tool_call_id,active.call);
        await api("POST","approvals/"+pending.approval_id+"/approve",{conversation_id:id});
        active.approved=true;
      }
      assert(active.tools?.includes("create_document"));
      const receipt=JSON.parse(active.receipt);
      assert(receipt.verified&&receipt.resource_id);
      assert.equal(receipt.name,"十分钟语法练习."+format);
      const outputs=(await api("GET","conversations/"+id+"/outputs")).outputs;
      assert.equal(outputs.length,1);assert.equal(outputs[0].resource_id,receipt.resource_id);
      await main.evaluate(()=>sessionStorage.setItem("yilian.setup.deferred","true"));
      await invoke(main,"desktop_window_open",{route:"/chat/"+id});
      await main.waitForURL("**/chat/"+id);
      const open=main.getByRole("button",{name:"预览附件 "+receipt.name,exact:true});
      const download=await fetch("http://127.0.0.1:"+port+"/api/resources/"+encodeURIComponent(receipt.resource_id)+"/content",
        {headers:{"X-Yilian-Control-Session":token},redirect:"error"});
      assert(download.ok);
      const bytes=Buffer.from(await download.arrayBuffer());
      assert.equal(bytes.length,receipt.size);
      if(format==="docx")assert.equal(bytes.subarray(0,2).toString(),"PK");
      else assert.equal(bytes.toString(),content);
      if(output)await writeFile(join(output,"sample."+format),bytes);
      await open.click();
      const dialog=main.getByRole("dialog");
      if(format==="html"){
        const button=dialog.frameLocator("iframe").getByRole("button",{name:"查看解析"});
        await button.click();
        await dialog.frameLocator("iframe").getByRole("button",{name:"收起解析"}).waitFor();
      }else await dialog.getByRole("cell",{name:"6 分钟"}).waitFor();
      if(output)await dialog.screenshot({path:join(output,"preview-"+format+".png"),animations:"disabled"});
      await dialog.locator("button[aria-label^=关闭]").click();
      await dialog.waitFor({state:"detached"});
      await main.reload({waitUntil:"domcontentloaded"});
      await until("attachment after reload",()=>open.isVisible());
      active.openedAndReloaded=true;
    }
    report.steps.push("带 TXT 和 DOCX 源文件名时，实际工具输出正确的 Word 和 HTML 扩展名。打开表格、点击交互按钮并重载核对。");
  }finally{local.closeAllConnections();local.close()}
}
