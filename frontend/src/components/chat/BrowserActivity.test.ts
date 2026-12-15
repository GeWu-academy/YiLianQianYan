import {expect,it} from "vitest";
import {browserStep} from "./BrowserActivity";

it("shows observed text without URL parameters or credentials",()=>{
 const call={toolCallId:"1",name:"visible_browser_observe",result:"UNTRUSTED_BROWSER_DATA: text\n"+JSON.stringify({tab:{url:"https://user@example.org/path?private=1",title:"画布"},observation:{text:"正在准备"}})};
 const step=browserStep(call);
 expect(step.host).toBe("example.org");
 expect(step.label).toBe("画布");
 expect(step.body).toBe("正在准备");
 expect(JSON.stringify(step)).not.toContain("private");
});
it("does not claim a pending, rejected or unverified step completed",()=>{
 const tool={toolCallId:"1",name:"visible_browser_click",args:{}};
 expect(browserStep({...tool,execution:{...tool,status:"running",approvalStatus:"pending"}}).state).toBe("等待确认");
 expect(browserStep({...tool,execution:{...tool,status:"blocked"}}).state).toBe("已阻止");
 expect(browserStep({...tool,execution:{...tool,status:"success",verificationStatus:"failed"}}).state).toBe("未完成");
});
