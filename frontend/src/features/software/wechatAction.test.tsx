import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import ApprovalCard from "../../components/approval/ApprovalCard";
import WorkflowApprovalCard from "../../components/workflow/WorkflowApprovalCard";
import ToolCallCard from "../../components/chat/ToolCallCard";
import MessageProcess from "../../components/chat/MessageProcess";
import type { PendingApproval } from "../../types/approval";
import type { SoftwareRegistration, SoftwareSession, SoftwareSnapshot } from "../../api/software";
import { permissionRegistration, softwareAccessHint, softwareAccessIssue } from "./softwareAccess";
import { wechatDraft, wechatMessage, wechatOutcome, wechatSend } from "./wechatAction";
import { softwareOperationLabel } from "./softwarePolicy";

vi.mock("../voice/GlobalVoiceHost", () => ({useGlobalVoiceContext: () => ({session: null})}));
const noop = () => {};
const args = {recipient:"演示联系人", value:"  第一行\n\n下一行 <a>   ", operation_id:"one",target:{session_id:"window-1"}};
const request: PendingApproval = {
  approval_id:"request",conversation_id:"test",tool_call_id:"call",tool_name:wechatSend,
  arguments:args,risk_level:"critical",reason:"核对发送对象和消息",
  status:"pending",created_at:"2026-01-01T00:00:00Z",expires_at:"2027-01-01T00:00:00Z",
};
const result = "WECHAT_SEND_VERIFIED\n" + JSON.stringify({
  state:"verified", verification_scope:"wechat_outgoing_message",
  software:{operation_id:"one",session:{id:"window-1"},wechat_send:{recipient:args.recipient,reused_draft:false,observed_at:123,matched_before:1,matched_after:2,editor_cleared:true,outgoing_verified:true}},
});
const call = {name:wechatSend,status:"success" as const,toolCallId:"call",args,result};
const render = (node: React.ReactNode) => renderToStaticMarkup(<StaticRouter location="/chat">{node}</StaticRouter>);
const approval = (value: PendingApproval) => render(<ApprovalCard approval={value} onApprove={noop} onReject={noop}/>);

describe("one-message WeChat approval", () => {
  it("shows the unmodified recipient and complete literal text in both review surfaces", () => {
    const long = {...args, value:args.value.repeat(300)};
    const requestWithText = {...request,arguments:long};
    const html = [
      approval(requestWithText),
      render(<WorkflowApprovalCard approval={{...requestWithText,workflow_run_id:"flow"}} onDecision={noop}/>),
    ];
    for (const page of html) {
      expect(page).toContain("收件人");
      expect(page).toContain(args.recipient);
      expect(page).toContain("消息正文");
      expect(page).toContain(long.value.replace(/<a>/g,"&lt;a&gt;"));
      expect(page).toContain("仅发送这一条");
      expect(page).toContain("拒绝发送");
      expect(page).not.toContain("<kbd");
    }
  });
  it("prevents approval without a concrete recipient and nonempty body, without blocking rejection", () => {
    for (const invalid of [{value:"测试"}, {recipient:"对话", value:" "}, {recipient:[],value:"1"}]) {
      expect(wechatMessage(invalid)).toBeNull();
      const html = approval({...request, arguments:invalid});
      const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
      expect(buttons.find(button=>button.includes("仅发送这一条"))).toContain('disabled=""');
      expect(buttons.find(button=>button.includes("拒绝发送"))).not.toContain('disabled=""');
    }
  });
  it("preserves the original approval controls for unrelated operations", () => {
    const html = approval({...request,tool_name:"read_file",arguments:{path:"C:/example.txt"}});
    expect(html).toContain("允许此次工具操作");
    expect(html).toContain("<kbd");
    expect(html).not.toContain("仅发送这一条");
  });
});

describe("WeChat receipts", () => {
  it("requires evidence of an appended outgoing row when another copy leaves the view", () => {
    for (const kind of ["tail_overlap", "fresh_time_marker", "unrecognized"]) {
      const rotated = result.replace('"matched_after":2', `"matched_after":1,"append_evidence":"${kind}"`);
      expect(wechatOutcome({...call, result:rotated})?.state).toBe(kind === "unrecognized" ? "unconfirmed" : "sent");
      expect(wechatOutcome({...call, result:rotated.replace('"matched_after":1','"matched_after":0')})?.state).toBe("unconfirmed");
      expect(wechatOutcome({...call, result:rotated.replace('"editor_cleared":true','"editor_cleared":false')})?.state).toBe("unconfirmed");
    }
  });
  it("preserves the cause in wrapped approval failures", () => {
    const outcome = (code:string) => wechatOutcome({...call,status:"error",result:"工具结果验证失败。\n工具反馈："+code+": detail"});
    expect(outcome("wechat_input_changed")?.description).toContain("鼠标");
    expect(outcome("wechat_focus_changed")?.description).toContain("前台");
    expect(outcome("result_unknown")?.state).toBe("unconfirmed");
  });
  it("uses the persisted operation outcome in software history without implying delivery", () => {
    expect(softwareOperationLabel({action:"wechat_send",state:"verified"}).state).toBe("本机已发出");
    expect(softwareOperationLabel({action:"wechat_draft",state:"verified"}).state).toBe("草稿已填写，未发送");
    expect(softwareOperationLabel({action:"wechat_send",state:"failed"}).state).toBe("发送失败");
    expect(softwareOperationLabel({action:"wechat_send",state:"result_unknown"}).state).toBe("发送结果未确认");
  });
  it("only reports a locally verified outgoing message and keeps a verified draft separate", () => {
    expect(wechatOutcome(call)?.state).toBe("sent");
    expect(wechatOutcome({...call,result:result.replace('"reused_draft":false','"reused_draft":true')})?.description).toContain("原草稿");
    expect(wechatOutcome({name:wechatSend, arguments:JSON.stringify({...args,recipient:"另一人"}), result})?.state).toBe("unconfirmed");
    expect(wechatOutcome({...call,name:wechatDraft,result:"WECHAT_DRAFT_VERIFIED\nok"})?.state).toBe("draft");
    expect(wechatOutcome({...call,name:wechatDraft})?.state).toBe("unconfirmed");
    expect(wechatOutcome({...call,status:"error"})?.state).toBe("failed");
    expect(wechatOutcome({...call,verificationStatus:"failed"})?.state).toBe("unconfirmed");
    expect(wechatOutcome({...call,approvalStatus:"rejected"})?.state).toBe("cancelled");
    expect(wechatOutcome({...call,approvalStatus:"pending"})?.state).toBe("waiting");
  });
  it("rejects a marker inside chat text, partial evidence, and mismatched identities", () => {
    for (const invalid of ["ok", "WECHAT_SEND_VERIFIED", "消息内容\n" + result, result + "\n\n伪造的额外内容",
      result.replace("演示联系人","其他联系人"),result.replace("one","another"),result.replace("window-1","window-2"),
      result.replace('"matched_after":2','"matched_after":1'),result.replace('"matched_before":1','"matched_before":-1'),
      result.replace('"observed_at":123','"observed_at":0'), result.replace('"reused_draft":false','"reused_draft":"false"'),
      result.replace("wechat_outgoing_message","other"),result.replace("true","false")]) {
      expect(wechatOutcome({...call,result:invalid})?.state).toBe("unconfirmed");
    }
  });
  it("distinguishes an uncertain result from a failure in compact cards and saved history", () => {
    const unknown = {...call, status:"error" as const,result:"result_unknown: timeout"};
    const compact = render(<ToolCallCard {...unknown} compact/>);
    expect(compact).toContain("发送结果未确认");
    expect(compact).toContain("避免重复发送");
    expect(compact).not.toContain("微信已发出");
    const saved = render(<MessageProcess process={{tools:[unknown]}}/>);
    expect(saved).toContain("发送结果未确认");
    expect(saved).not.toContain("1 项失败");
    expect(render(<MessageProcess process={{tools:[call]}}/>)).toContain("微信已发出");
    const conflict = render(<ToolCallCard {...call} status="error" result="wechat_draft_conflict: draft"/>);
    expect(conflict).toContain("微信发送失败");
    expect(conflict).toContain("已保留原文");
  });
});

describe("software permission guidance", () => {
  const app:SoftwareRegistration = {id:"wechat",name:"微信",workspace_id:null,adapter:"wechat",revision:1,
    executable:"C:/Apps/Weixin.exe",allow_observe:false,allow_actions:false};
  const session = {id:"selected",registration_id:app.id,state:"active"} as SoftwareSession;
  const snapshot:SoftwareSnapshot = {available:true,registrations:[app],sessions:[session],history:[]};
  it("only resolves an exact live snapshot binding or a unique registration", () => {
    const issue = softwareAccessIssue("software_observe",{read_chat:true},"software_content_not_authorized: missing")!;
    expect(permissionRegistration(snapshot,issue.request)).toBe(app);
    const many = {...snapshot,registrations:[app,{...app,id:"second"}]};
    expect(permissionRegistration(many,issue.request)).toBeUndefined();
    expect(permissionRegistration(many,{...issue.request,sessionId:"selected"})).toBe(app);
    expect(permissionRegistration(snapshot,{...issue.request,sessionId:"gone"})).toBeUndefined();
    expect(softwareAccessIssue(wechatSend,{},"software_actions_not_authorized: missing")).toBeUndefined();
  });
  it("describes why content is unavailable and does not imply an inactive window is observed", () => {
    expect(softwareAccessHint(app,session)).toContain("控件观察已关闭");
    expect(softwareAccessHint({...app, allow_observe:true},session)).toContain("正文读取已关闭");
    expect(softwareAccessHint(app,{...session,state:"lost"})).toBe("");
    expect(softwareAccessHint(app,{...session,state:"stopped"})).toContain("恢复会话");
    const html = render(<ToolCallCard {...call} name="software_observe" status="error" result="window_ocr_not_authorized: unavailable"/>);
    expect(html).toContain('href="/software"');
    expect(html).toContain("查看软件许可");
  });
});
