import {it,expect} from "vitest";
import {chooseRoute} from "./desktopMove";
import {chatRows,excerpt,proofs,emptyRules,profileFor} from "./managedPolicy";
import type {SoftwareRegistration,SoftwareSession,SoftwareMonitorStatus} from "../../api/software";
const app={adapter:"wechat",allow_observe:true,allow_content:true,executable:"C:/Test/Weixin.exe"} as SoftwareRegistration;
const session={id:"a",generation:4,state:"active",window:{mode:"independent",visible:true,identity:{class_name:"Qt",pid:8}}} as SoftwareSession;
it("separates draft, dividers, and identical adjacent messages",()=>{
 const chat={title:"测试群",draft:"未发送的内容",minimized:true,messages:["你好","你好"]};
 const rows=chatRows(chat);
 rows.unshift({...rows[0],kind:"separator",text:"09:34"});
 const sent=excerpt(chat.title,rows,[0,1,2]);
 expect(sent).not.toContain("09:34");
 expect(sent).not.toContain(chat.draft);
 expect(sent.match(/你好/g)).toHaveLength(2);
 expect(excerpt(chat.title,rows,[])).toBe("");
});
it("does not carry monitoring proof to another window",()=>{
 const m={session_id:"b",reading_chat:true,content_state:"watching",latest:{kind:"wechat_messages_received"}} as SoftwareMonitorStatus;
 expect(proofs(app,session,emptyRules,undefined,m)[2].status).toBe("待检查");
 expect(proofs(app,session,emptyRules,undefined,{...m,session_id:"a"})[2].status).toBe("已读取");
 expect(proofs(app,session,{...emptyRules,block_monitor:true},undefined,{...m,session_id:"a"})[3].status).toBe("已暂停");
});
it("rechecks evidence generation and never grants control from process evidence",()=>{
 const evidence={session_id:"a",registration_id:"w",generation:3,entries:[{dimension:"operate" as const,status:"verified" as const,evidence_id:"y",source:"control",observed_at:100}]};
 expect(proofs({...app,allow_actions:true},session,emptyRules,evidence)[4].status).toBe("未测试");
 expect(proofs({...app,allow_actions:true},session,emptyRules,{...evidence,generation:4})[4].status).toBe("已核对");
});
it("prefers preserving current sessions and honors explicitly selected environments",()=>{
 expect(chooseRoute("auto",app)).toBe("host");
 expect(chooseRoute("away",app)).toBe("away");
 expect(chooseRoute("auto",{adapter:"generic",executable:"C:/Windows/notepad.exe"})).toBe("isolated");
 expect(profileFor({...app,adapter:"generic",executable:"C:/bin/excel.exe"})).toBe("表格");
});
