import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";

export async function exercisePlanIntent({main,invoke,port,report,fixtureData}) {
  const token=await invoke(main,"get_control_session_token");
  async function api(method,path,body){
    const response=await fetch("http://127.0.0.1:"+port+"/api/"+path,{
      method, headers:{"Content-Type":"application/json","X-Yilian-Control-Session":token},
      body:body===undefined?undefined:JSON.stringify(body)});
    assert(response.ok,path+" failed "+response.status);
    if(!response.headers.get("content-type")?.includes("event-stream"))return response.json();
    return (await response.text()).split("\n").filter(s=>s.startsWith("data:")).map(s=>JSON.parse(s.slice(5)));
  }
  // Deliberately unavailable model. This workflow must return the persisted
  // local receipt even without generation, with no billable requests.
  let calls=0;
  const unavailable=createServer((_,res)=>{calls++;res.writeHead(503).end();});
  unavailable.listen(0,"127.0.0.1");await once(unavailable,"listening");
  try{
    const config=await api("GET","settings");
    await api("PUT","settings",{...config,model:{...config.model,provider:"openai",name:"unused-model",
      base_url:"http://127.0.0.1:"+unavailable.address().port,api_key_env:"YILIAN_PREVIEW_FIXTURE_KEY",api_key_ref:null}});
    await main.evaluate(()=>{sessionStorage.setItem("yilian.setup.deferred","true");});
    const title="自检工程实践，并完成所有任务";
    const flow=["加个日程，今天白天需要自检下工程实践，并把所有任务均完成下","上午10点和下午3点各提醒下","加入到待办事上面去啊"];
    const day=()=>api("GET","proactive/day");
    if(process.argv.includes("--agenda-history")){
      // Reproduce an old conversation across a Sunday/Monday boundary.
      // Seed only disconnected transcript rows, through the private fixture profile.
      const {join,dirname,basename}=await import("node:path");
      const {tmpdir}=await import("node:os");
      const {realpath,readFile}=await import("node:fs/promises");
      const {DatabaseSync}=await import("node:sqlite");
      const dir=await realpath(fixtureData);
      assert(report.desktopName.startsWith("YiLianWorkbenchQA-")&&basename(dirname(dir)).startsWith("yilian-widget-release-"));
      assert.equal(dirname(dirname(dir)),await realpath(tmpdir()));
      const registry=JSON.parse(await readFile(join(dir,"profile-registry.json"),"utf8"));
      const file=await realpath(join(dir,"profiles",registry.profiles[registry.active_profile_id].directory_name,"app.db"));
      assert.equal(dirname(dirname(dirname(file))),dir);
      const today=new Date((await day()).date+"T12:00:00");
      const sunday=new Date(today);
      sunday.setDate(today.getDate()-((today.getDay()+6)%7)-1);
      const shift=(today.getDay()+6)%7<=2?3:10;
      const date=new Date(sunday);
      date.setDate(sunday.getDate()+shift);
      const expected=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
      const note="记一下，"+(shift===3?"下周3":"下下周3")+"考计算机网络";
      const command="记到待办事项去",reply="只知道日期，时间不确定";
      const histories=report.prior=[];
      for(const mode of ["auto","work"]){
        for(const paused of [false,true]){
          const {id}=await api("POST","conversations",{title:"迁移前的考试记录"});
          const rows=[["user",note],["assistant","已记下，按长期档案保存。"]];
          if(paused)rows.push(["user",command],["assistant","待办事项要记到几点？计算机网络考试的具体时间是？"]);
          const db=new DatabaseSync(file);
          try{
            // Seed the whole example together while the test client is updating its own startup state.
            db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
            const insert=db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,?,?,?)");
            for(const [i,[role,content]] of rows.entries())insert.run(crypto.randomUUID(),id,role,content,sunday.getTime()+i);
            db.exec("COMMIT");
          }finally{db.close();}
          const message=paused?reply:command;
          const events=await api("POST","chat",{conversation_id:id,message,workspace_mode:mode});
          const tasks=(await day()).plan.upcoming.filter(t=>t.chat?.conversation_id===id);
          const row={mode,message,expected,count:tasks.length,date:tasks[0]?.date,title:tasks[0]?.title,tools:events.filter(e=>e.type==="tool_end").map(e=>e.tool_name)};
          histories.push(row);
          assert.deepEqual(row.tools,["schedule_todo"]);
          assert.equal(tasks.length,1);
          assert.equal(row.date,expected);
          assert.equal(row.title,"考计算机网络");
          assert(tasks[0].deadline_only&&tasks[0].minutes===0&&!tasks[0].reminders?.length);
        }
      }
      assert.equal((await api("POST","memories/extract",{mode:"recent"})).candidate_ids.length,0);
      assert.equal(calls,0);
      report.modelCalls=calls;
      report.steps.push("模拟旧对话，按周日原消息日期从记忆转待办，追问答复也可落库，未引入长期记忆候选。");
      return;
    }
    if(process.argv.includes("--agenda-date-answers")){
      const rows=report.dateAnswers=[];
      const base=(await day()).date;
      const offset=n=>new Date(Date.parse(base)+n*86400000).toISOString().slice(0,10);
      const date=offset(2);
      const [,month,dayOfMonth]=date.split("-");
      const entries=async id=>(await day()).plan.upcoming.filter(t=>t.chat?.conversation_id===id);
      for(const mode of ["auto","work"]){
        const {id}=await api("POST","conversations",{title:"只要日期 "+mode});
        const opts={conversation_id:id,workspace_mode:mode};
        const message="加一条待办，"+month+"月"+dayOfMonth+"日归还图书，先问我几点提醒，等我回答后再提醒";
        const events=await api("POST","chat",{...opts,message});
        const route=events.find(e=>e.type==="interaction_route");
        const row={mode,message,workflow:route?.workflow_id};
        rows.push(row);
        assert.equal(row.workflow,"agenda-answer");
        assert.equal((await entries(id)).length,0);
        const [q]=await api("GET","conversations/"+id+"/inputs");
        assert(q);
        const answer={revision:q.revision,option_id:null,text:"只知道日期，时间不确定"};
        const resumed=await api("POST","conversation-inputs/"+q.question_id+"/answer",answer);
        row.tools=resumed.filter(e=>e.type==="tool_end").map(e=>e.tool_name);
        assert.deepEqual(row.tools,["schedule_todo"]);
        const after=await entries(id);
        assert.equal(after.length,1);
        assert.equal(after[0].title,"归还图书");
        assert.equal(after[0].date,date);
        assert.equal(after[0].minutes,0);
        assert.deepEqual(after[0].reminders??[],[]);
        assert.equal((await api("GET","conversations/"+id+"/inputs")).length,0);
        await assert.rejects(api("POST","conversation-inputs/"+q.question_id+"/answer",answer),/409/);
        assert.equal((await entries(id)).length,1);
        Object.assign(row,{date,deadlineOnly:after[0].deadline_only,reminders:[],replayRejected:true});
      }
      report.modelCalls=calls;
      assert.equal(calls,0);
      report.steps.push("先等答复，日期已知时不再追问，按日期保存，重复提交被拒绝。");
      return;
    }
    if(process.argv.includes("--agenda-dates")){
      const today=(await day()).date;
      const offset=(n)=>new Date(Date.parse(today)+86400000*n).toISOString().slice(0,10);
      const nextWed=offset(9-(new Date(today).getUTCDay()+6)%7);
      const turns=report.dated=[];
      for(const mode of ["auto","work"]){
        const {id}=await api("POST","conversations",{title:"日期待办 "+mode});
        const opts={conversation_id:id,workspace_mode:mode,...(mode==="work"?{workflow_id:"research"}:{})};
        const read=async()=> (await day()).plan.upcoming.filter(t=>t.chat?.conversation_id===id);
        let identity;
        for(const message of ["记一下，下周3考计算机网络","记到待办事项去","只知道日期，时间不确定","当天上午九点提醒我"]){
          const events=await api("POST","chat",{...opts,message});
          const route=events.find(e=>e.type==="interaction_route");
          const tasks=await read(), task=tasks[0];
          const tools=events.filter(e=>e.type==="tool_end").map(e=>e.tool_name);
          const reply=events.find(e=>e.type==="done")?.result;
          turns.push({mode,message,workflow:route?.workflow_id,available:route?.available_tools,tools,count:tasks.length,
            date:task?.date,title:task?.title,reminders:task?.reminders??[],reply});
          if(process.argv.includes("--before-dates"))continue;
          assert.deepEqual(tools,["schedule_todo"],message);
          assert.deepEqual(route.available_tools,["schedule_todo"]);
          assert.equal(tasks.length,1);
          identity??=task.id;
          assert.equal(task.id,identity);
          assert.equal(task.date,nextWed);
          assert.equal(task.deadline,nextWed);
          assert(task.deadline_only&&task.minutes===0&&!task.completed);
          assert.equal(task.title,"考计算机网络");
          assert.deepEqual(task.reminders??[],message.includes("九点")?[540]:[]);
          assert(reply.includes(nextWed)&&reply.includes(task.title));
          assert.equal((await api("GET","conversations/"+id+"/inputs")).length,0);
        }
        if(process.argv.includes("--before-dates"))break;
        await invoke(main,"desktop_window_open",{route:"/chat/"+id});
        await main.waitForURL("**/chat/"+id);
        await main.getByRole("link",{name:"查看待办和提醒",exact:true}).last().click();
        await main.waitForURL("**/today?view=agenda");
        await main.getByRole("region",{name:"截止待办"}).locator(".td-due").filter({hasText:"考计算机网络"}).first().waitFor();
        await main.reload({waitUntil:"domcontentloaded"});
        assert.equal((await read())[0].id,identity);
      }
      report.modelCalls=calls;
      if(process.argv.includes("--before-dates")){
        assert(turns.some(t=>t.count===0));
        return;
      }
      assert.equal(calls,0);
      assert(!(await api("GET","memories/library")).some(m=>m.content.includes("计算机网络")));
      report.steps.push("两种模式各四轮，核对原始日期、无时段、单条记录、后补提醒和待办页面，未写长期记忆。");
      return;
    }
    if(process.argv.includes("--agenda-draft")){
      await api("POST","workflows/research/activate");
      await invoke(main,"desktop_window_open",{route:"/chat"});
      await main.waitForURL(url=>url.pathname==="/chat");
      const draft=report.freshChat=[];
      let expectedId;
      const original="加个日程，今天下午或晚上需要自检下工程实践，并把所有任务均完成下";
      for(const [i,message] of [original,"下午三点和晚上七点各提醒我","加入到待办事上面去啊","再加一条待办，明天归还图书"].entries()){
        const field=main.locator(".composer-card textarea");
        await field.fill(message);
        const posted=main.waitForRequest(req=>req.method()==="POST"&&new URL(req.url()).pathname==="/api/chat");
        const [req]=await Promise.all([posted,main.getByRole("button",{name:"发送消息",exact:true}).click()]);
        const data=req.postDataJSON();
        assert(data.conversation_id&&!data.workflow_id&&data.message===message);
        expectedId??=data.conversation_id;
        assert.equal(data.conversation_id,expectedId);
        const response=await req.response();
        assert(response.ok());
        await response.finished();
        const view=await day();
        const saved=view.plan.upcoming.filter(t=>t.chat?.conversation_id===expectedId);
        const t=saved.find(t=>t.title.includes("工程实践"));
        const record={message,mode:data.workspace_mode,revision:view.revision,count:saved.length,reminders:t?.reminders??[],titles:saved.map(t=>t.title)};
        draft.push(record);
        assert.equal(saved.length,i<3?1:2);
        assert.equal(t.title,"下午或晚上 · "+title);
        assert.deepEqual(record.reminders,i?[900,1140]:[]);
        if(i===2)assert.equal(record.revision,draft[1].revision);
        if(i===3)assert(saved.some(t=>t.title==="归还图书"&&!t.reminders?.length&&t.date!==view.date));
        await main.getByRole("link",{name:"查看待办和提醒",exact:true}).nth(i).waitFor();
      }
      assert.equal(calls,0);
      report.modelCalls=calls;
      return;
    }
    if(process.argv.includes("--one-turn-template")){
      const route="/capabilities?category=workflow&workflow_tab=templates";
      const choose=async()=>{
        await invoke(main,"desktop_window_open",{route});
        await main.getByRole("button",{name:"仅下一条消息使用 深度研究",exact:true}).click();
        await main.waitForURL(url=>url.pathname==="/chat");
        const chip=main.getByRole("button",{name:"取消本次模板 深度研究",exact:true});
        await chip.waitFor();
        return chip;
      };
      const chip=await choose();
      await chip.focus();
      await main.keyboard.press("Enter");
      await chip.waitFor({state:"detached"});
      await choose();
      const used=report.turns=[];
      for(const message of ["添加待办：核对材料清单","明天新建日程：归还图书"]){
        const input=main.locator(".composer-card textarea");
        await input.fill(message);
        const posted=main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat");
        const [req]=await Promise.all([posted,main.getByRole("button",{name:"发送消息",exact:true}).click()]);
        const res=await req.response();
        const record={template:req.postDataJSON().workflow_id??null};
        used.push(record);
        assert(res?.ok());
        await res.finished();
        record.stored=(await day()).plan.upcoming.some(t=>t.chat?.conversation_id===req.postDataJSON().conversation_id&&message.includes(t.title));
        assert(record.stored);
        await main.getByRole("link",{name:"查看待办和提醒",exact:true}).nth(used.length-1).waitFor();
      }
      assert.deepEqual(used.map(t=>t.template),["research",null]);
      assert.equal(calls,0);
      report.steps.push("模板页可选用一次或键盘取消，发送后下一条恢复自动分配。");
      return;
    }
    if(process.argv.includes("--agenda-composer")){
      const sample="加个日程，今天下午或晚上需要自检下工程实践，并把所有任务均完成下";
      const {workflows}=await api("GET","workflows");
      const research=workflows.find(w=>w.id==="research");
      assert(research);
      await api("POST","workflows/research/activate");
      const seen=report.composer=[];
      for(const mode of ["auto","work"]){
        const {id}=await api("POST","conversations",{title:"输入框回归 "+mode});
        await api("PUT","conversations/"+id+"/mode",{mode});
        await invoke(main,"desktop_window_open",{route:"/chat/"+id});
        await main.waitForURL("**/chat/"+id);
        if(process.argv.includes("--baseline")){
          await main.locator(".chat-header-workflow").filter({hasText:research.name}).waitFor({state:"attached"});
        }else{
          await main.locator('.chat-region[data-workspace-mode="'+mode+'"]').waitFor();
          assert.equal(await main.locator(".chat-header-workflow").count(),0);
        }
        const input=main.locator(".composer-card textarea");
        await input.fill(sample);
        const posted=main.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/chat");
        const [request]=await Promise.all([posted,input.press("Enter")]);
        const body=request.postDataJSON();
        const record={mode:body.workspace_mode,workflow:body.workflow_id,exact:body.message===sample};
        seen.push(record);
        assert.equal(record.mode,mode);
        assert.equal(record.workflow,process.argv.includes("--baseline")?"research":undefined);
        assert(record.exact);
        const response=await request.response();
        assert(response?.ok());
        await response.finished();
        const route=(await response.text()).split("\n").filter(line=>line.startsWith("data:")).map(line=>JSON.parse(line.slice(5))).find(e=>e.type==="interaction_route");
        record.selected=route?.workflow_id;
        record.source=route?.workflow_source;
        const view=await day();
        const tasks=view.plan.upcoming.filter(t=>t.chat?.conversation_id===id);
        record.count=tasks.length;
        record.modelCalls=calls;
        record.title=tasks[0]?.title;
        assert.equal(record.count,1,"composer failed to persist the requested task");
        assert.equal(record.modelCalls,0);
        assert.equal(record.selected,"agenda");
        assert.equal(record.source,"auto");
        assert.equal(tasks[0].date,view.date);
        assert(tasks[0].deadline_only&&!tasks[0].completed);
        assert.equal(tasks[0].minutes,0);
        assert.deepEqual(tasks[0].reminders??[],[]);
        assert(record.title.includes("下午或晚上")&&record.title.includes("自检工程实践")&&record.title.includes("完成所有任务"));
        const link=main.getByRole("link",{name:"查看待办和提醒",exact:true}).last();
        await link.waitFor();
        await link.click();
        await main.waitForURL("**/today?view=agenda");
        await main.reload({waitUntil:"domcontentloaded"});
        await main.getByRole("region",{name:"截止待办"}).locator(".td-due").filter({hasText:record.title}).first().waitFor();
        record.visibleAfterReload=true;
        const follow=await api("POST","chat",{conversation_id:id,workspace_mode:mode,message:"下午三点和晚上七点各提醒我"});
        const reread=(await day()).plan.upcoming.filter(t=>t.chat?.conversation_id===id);
        assert.equal(reread.length,1);
        assert.equal(reread[0].id,tasks[0].id);
        assert.deepEqual(reread[0].reminders,[900,1140]);
        assert(follow.some(e=>e.type==="done"&&e.result?.includes("19:00")));
        record.updatedSameItem=true;
      }
      report.steps.push("深度研究已激活，自动、工作模式分别在聊天输入框发送，验证请求、回执、待办和刷新后列表。");
      return;
    }
    if(process.argv.includes("--agenda-matrix")){
      const {workflows}=await api("GET","workflows");
      const active=workflows.filter(w=>w.is_builtin).map(w=>w.id);
      assert(active.includes("research")&&active.length>=6);
      const rows=report.matrix=[];
      const before=process.argv.includes("--baseline");
      const cases=[
        ["加个日程，今天下午或晚上需要自检下工程实践，并把所有任务均完成下","自检工程实践，并完成所有任务",0,[]],
        ["给明天新建一条待办：归还图书","归还图书",1,[]],
        ["后天上午九点半提醒我提交报告","提交报告",2,[570]],
        ["请把整理资料加到今日计划","整理资料",0,[]],
      ];
      const epoch=Date.parse((await day()).date);
      for(const mode of ["auto","work"]){
        for(const [i,w] of [undefined,...active].entries()){
          const {id}=await api("POST","conversations",{title:"工作流对照 "+(w??"无")+mode});
          const [message,name,offset,times]=cases[!w||w==="research"?0:1+i%3];
          const events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,workflow_id:w,message});
          const route=events.find(e=>e.type==="interaction_route");
          const view=await day();
          const tasks=view.plan.upcoming.filter(t=>t.chat?.conversation_id===id);
          const [t]=tasks;
          const actual=events.filter(e=>e.type==="tool_end").map(e=>e.tool_name);
          const pass=tasks.length===1&&(before?t.title.includes(name):t.title===(offset===0&&name===title?"下午或晚上 · "+name:name))&&Date.parse(t.date)===epoch+offset*86400000&&
            t.deadline_only&&t.minutes===0&&!t.completed&&JSON.stringify(t.reminders??[])===JSON.stringify(times)&&
            actual.join(",")==="schedule_todo"&&route?.available_tools.join(",")==="schedule_todo"&&
            events.some(e=>e.type==="done"&&e.result?.includes(t.title));
          rows.push({mode,workflow:w??null,selected:route?.workflow_id,message,count:tasks.length,title:t?.title,tools:actual,pass});
        }
      }
      report.modelCalls=calls;
      report.saved=rows.filter(t=>t.pass).length;
      if(before){
        assert(rows.some(t=>t.workflow==="research"&&!t.pass));
        assert(rows.some(t=>!t.workflow&&t.pass));
      }else{
        assert.deepEqual(rows.filter(r=>!r.pass),[]);
        assert.equal(calls,0);
      }
      return;
    }
    if(process.argv.includes("--agenda-boundaries")){
      const checks=report.boundaries=[];
      const msg="给今天加个待办：复习英语，先问我选上午10点还是下午3点，等我回答后再提醒";
      for(const mode of ["auto","work"]){
        const {id}=await api("POST","conversations",{title:"答复后写入 "+mode});
        const opts={conversation_id:id,workspace_mode:mode,workflow_id:"research"};
        const actions=await api("POST","chat",{...opts,message:msg});
        assert(actions.some(e=>e.type==="interaction_route"&&e.workflow_id==="agenda-answer"));
        const entries=async()=> (await day()).plan.upcoming.filter(item=>item.chat?.conversation_id===id);
        assert.equal((await entries()).length,0);
        const [q]=await api("GET","conversations/"+id+"/inputs");
        assert(q);
        const reply={revision:q.revision,option_id:q.options[1].id,text:""};
        await api("POST","conversation-inputs/"+q.question_id+"/answer",reply);
        assert.equal((await entries()).length,1);
        assert.deepEqual((await entries())[0].reminders,[900]);
        await assert.rejects(api("POST","conversation-inputs/"+q.question_id+"/answer",reply),/409/);
        assert.equal((await entries()).length,1);
        checks.push({mode,wait:true,answer:true,replayRejected:true});
        const text="我喜欢把"+(mode==="auto"?"周报":"月报")+"写成表格";
        const memory=await api("POST","chat",{...opts,message:"请记住，"+text});
        assert(memory.some(e=>e.type==="interaction_route"&&e.workflow_id==="memory"));
        assert((await api("GET","memories")).some(m=>m.content.includes(text)));
        checks.push({mode,memory:true});
      }
      assert.equal(calls,0);
      for(const [mode,message] of [
        ["auto","不要把会议加入待办"],["work","怎么添加待办？"],
        ["auto","举个例子说明怎么新建日程"],["work","我上次说加个日程，你却没有加"],
        ["chat","今天加个待办，提交报告"],["create","加个日程，检查清单"],
        ["auto","提醒我明天25:65提交报告"],
      ]){
        const {id}=await api("POST","conversations",{title:"边界检查"});
        const initial=await day();
        const events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,workflow_id:"research",message});
        assert.equal((await day()).revision,initial.revision,message);
        assert(!events.some(e=>e.type==="tool_end"&&e.tool_name==="schedule_todo"),message);
        checks.push({mode,message,unchanged:true});
      }
      return;
    }
    const initial=await day();
    const entries=report.agenda=[];
    let first;
    for(const mode of ["auto","work"]){
      const {id}=await api("POST","conversations",{title:"工程实践 "+mode});
      first??=id;
      const results=[];
      entries.push({mode,results});
      for(const [i,message] of flow.entries()){
        const events=await api("POST","chat",{conversation_id:id,workspace_mode:mode,message});
        const route=events.find(e=>e.type==="interaction_route");
        const reply=events.find(e=>e.type==="done")?.result;
        const view=await day();
        const tasks=view.plan.upcoming.filter(t=>t.chat?.conversation_id===id);
        results.push({tools:route?.available_tools,reply,count:tasks.length,revision:view.revision,reminders:tasks[0]?.reminders??[]});
        assert.deepEqual(route?.available_tools,["schedule_todo"]);
        assert.equal(tasks.length,1);
        assert.equal(tasks[0].title,title);
        assert.equal(tasks[0].date,view.date);
        assert.equal(tasks[0].deadline_only,true);
        assert.equal(tasks[0].minutes,0);
        assert(!tasks[0].completed);
        assert.deepEqual(view.agenda,initial.agenda);
        assert(reply?.includes(title));
        if(i>0){
          assert.deepEqual(tasks[0].reminders,[600,900]);
          assert(reply.includes("10:00")&&reply.includes("15:00"));
        }
        if(i===2)assert.equal(view.revision,results[1].revision);
      }
    }
    report.modelCalls=calls;
    assert.equal(calls,0);
    report.steps.push("自动、工作模式各验证三轮实际对话，正式待办回读成功，提醒去重，未调用模型。");
    await invoke(main,"desktop_window_open",{route:"/chat/"+first});
    await main.waitForURL("**/chat/"+first);
    const link=main.getByRole("link",{name:"查看待办和提醒",exact:true}).last();
    await link.click();
    await main.waitForURL("**/today?view=agenda");
    const due=main.getByRole("region",{name:"截止待办"});
    const row=due.locator(".td-due").filter({hasText:title}).first();
    await row.locator(".td-reminder-times").waitFor();
    assert.deepEqual(await row.locator(".td-reminder-times time").allTextContents(),["10:00","15:00"]);
    await row.getByRole("button",{name:"编辑 "+title,exact:true}).click();
    const editor=main.getByRole("dialog",{name:"调整安排"});
    assert.equal(await editor.getByLabel("提醒时间 1",{exact:true}).inputValue(),"10:00");
    assert.equal(await editor.getByLabel("提醒时间 2",{exact:true}).inputValue(),"15:00");
    await editor.getByRole("button",{name:"取消",exact:true}).click();
    await main.reload({waitUntil:"domcontentloaded"});
    await row.locator(".td-reminder-times").waitFor();
    assert.deepEqual(await row.locator(".td-reminder-times time").allTextContents(),["10:00","15:00"]);
    report.steps.push("点对话回执跳转今日计划，列表、编辑弹窗和刷新后均保留两次提醒。");
    const before=await day();
    const fileTurn=await api("POST","chat",{conversation_id:first,workspace_mode:"auto",message:"写进工作空间里的文件"});
    const selected=fileTurn.find(event=>event.type==="interaction_route");
    report.fileTurnTools=selected?.available_tools;
    assert(report.fileTurnTools?.includes("write_file"));
    assert(!report.fileTurnTools?.includes("schedule_todo"));
    assert.equal((await day()).revision,before.revision);
    report.steps.push("另行明确要求写文件时，工具范围转为工作区文件，不再重复添加待办。此步骤只验证路由。");
  }finally{unavailable.closeAllConnections();unavailable.close();}
}
