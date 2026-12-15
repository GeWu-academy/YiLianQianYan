import type { ToolCallRecord } from "../../types";

export const wechatSend = "software_wechat_send";
export const wechatDraft = "software_wechat_draft";

export function wechatMessage(args: Record<string, unknown>) {
  const { recipient, value } = args;
  // Validate without normalizing the strings that the user must review.
  return typeof recipient === "string" && recipient.trim() && typeof value === "string" && value.trim()
    ? { recipient, value } : null;
}

type Result = Pick<ToolCallRecord, "name" | "result" | "approvalStatus" | "verificationStatus"> & {
  status?: ToolCallRecord["status"];
  args?: Record<string, unknown>;
  arguments?: string;
};

export interface WechatOutcome {
  state: "waiting" | "running" | "cancelled" | "sent" | "draft" | "failed" | "unconfirmed";
  title: string;
  description: string;
}

const failureReasons: Record<string, string> = {
  window_closed: "微信窗口已关闭。请重新连接微信主窗口，再检查会话。",
  wechat_ambiguous_recipient: "找到了同名会话。请先在微信中为收件人设置唯一备注。",
  wechat_recipient_not_found: "微信会话列表中没有找到完全匹配的收件人。",
  wechat_recipient_unverified: "收件人与当前微信聊天未能核对一致。",
  wechat_group_unsupported: "群聊请先打开目标群，再明确指定发送到当前会话。",
  wechat_draft_conflict: "输入框中已有不同的草稿，已保留原文。",
  wechat_draft_changed: "微信草稿已变化，请先检查输入框。",
  wechat_send_obscured: "微信发送按钮被其他窗口遮挡，未点击。",
  wechat_target_changed: "微信窗口或当前聊天已切换，请核对原会话。",
  wechat_target_hidden: "请先将微信移回主桌面。",
  wechat_scope_changed: "微信连接已变化，这次确认已失效。",
  wechat_window_hidden: "未能恢复微信窗口，未点击发送。请打开微信主窗口并检查连接。",
  wechat_focus_changed: "微信未能保持在前台，未点击发送。请关闭遮挡的弹窗并核对草稿。",
  wechat_input_changed: "鼠标或按键仍在使用，未点击发送。请核对微信输入框中保留的草稿。",
  wechat_selection_failed: "未切换到指定单聊。请打开目标聊天并核对完整备注名。",
  wechat_send_unavailable: "发送按钮不可用。请检查聊天窗口和草稿。",
  wechat_control_unavailable: "无法确认微信控件。请检查目标聊天和输入框。",
  wechat_editor_readonly: "微信输入框只读。请确认当前单聊允许输入。",
  wechat_draft_failed: "微信未接受草稿，未点击发送。请检查输入框。",
  wechat_main_required: "请先在软件挂载中连接微信主窗口。",
};

function confirmedSend(line: string | undefined, request: Result) {
  if (!line) return null;
  try {
    const args = request.args ?? (request.arguments ? JSON.parse(request.arguments) : {});
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    const data = JSON.parse(line);
    const receipt = data?.software?.wechat_send;
    const operation = data?.software?.operation_id;
    const session = (args?.target as {session_id?: unknown} | undefined)?.session_id;
    const valid = data?.state === "verified" && data?.verification_scope === "wechat_outgoing_message"
      && receipt?.outgoing_verified === true && receipt?.editor_cleared === true
      && Number.isSafeInteger(receipt.observed_at) && receipt.observed_at > 0
      && typeof receipt.reused_draft === "boolean"
      && Number.isSafeInteger(receipt.matched_before) && receipt.matched_before >= 0
      && Number.isSafeInteger(receipt.matched_after) && receipt.matched_after > 0
      && (receipt.append_evidence === "tail_overlap" || receipt.append_evidence === "fresh_time_marker"
        || (receipt.append_evidence == null && receipt.matched_after > receipt.matched_before))
      && typeof receipt.recipient === "string" && receipt.recipient.trim().length > 0
      && typeof operation === "string" && operation.trim().length > 0
      && (args?.recipient === undefined || (typeof args.recipient === "string" && receipt.recipient.trim() === args.recipient.trim()))
      && (args?.operation_id === undefined || operation === args.operation_id)
      && (session === undefined || session === data.software.session?.id);
    return valid ? { reused: receipt.reused_draft } : null;
  } catch {
    return null;
  }
}

export function wechatOutcome(request: Result): WechatOutcome | null {
  const { name, result, status, approvalStatus, verificationStatus } = request;
  const send = name === wechatSend;
  if (!send && name !== wechatDraft) return null;
  if (approvalStatus === "rejected" || approvalStatus === "cancelled" || approvalStatus === "expired") {
    return { state: "cancelled", title: send ? "未发送" : "未填写草稿",
      description: approvalStatus === "rejected" ? "已拒绝这次操作。" : approvalStatus === "expired" ? "确认已过期。" : "这次操作已取消。" };
  }
  if (approvalStatus === "pending" || status === "blocked") {
    return { state: "waiting", title: "等待确认", description: send ? "请核对收件人和消息正文，当前尚未发送。" : "只填写微信草稿，不会发送。" };
  }
  if (status === "running" || verificationStatus === "pending") {
    return { state: "running", title: send ? "正在核对发送结果" : "正在核对草稿", description: "请等待微信窗口返回结果。" };
  }
  // Only the host receipt on its own first line can establish an outcome.
  // Window content and the message itself can contain arbitrary strings.
  const marker = result?.split(/\r?\n/, 1)[0] ?? "";
  if (status !== "error" && verificationStatus !== "failed") {
    if (send && marker === "WECHAT_SEND_VERIFIED") {
      const receipt = confirmedSend(result?.slice(marker.length), request);
      if (receipt) return { state:"sent", title:"微信已发出", description:
        (receipt.reused ? "已直接发出内容相同的原草稿。" : "已在本机微信核对发出记录。") + "送达和已读状态未知。" };
    } else if (!send && marker === "WECHAT_DRAFT_VERIFIED") {
      return { state:"draft", title:"已填写草稿", description:"已核对微信输入框中的草稿，消息尚未发送。" };
    }
  }
  const detail = marker.startsWith("工具结果验证失败") ? result?.match(/^工具反馈：([^\r\n]*)/m)?.[1] ?? marker : marker;
  if ((status === "error" || (!status && /^\w+: /.test(detail))) && result
    && !/result_unknown|wechat_draft_unverified|timed?\s*out|timeout|未确认|结果未知|结果不确定|执行中断/i.test(detail)) {
    return { state:"failed", title:send ? "微信发送失败" : "草稿填写失败",
      description: failureReasons[detail.split(":",1)[0]] ?? (send ? "本次操作失败，请先在微信中核对会话。": "请检查微信连接和控件操作许可。") };
  }
  return { state:"unconfirmed", title: send ? "发送结果未确认" : "草稿结果未确认",
    description: send ? "请先查看微信里的最新消息，再到「软件挂载」核对未知结果，避免重复发送。" : "请到微信检查输入框中的草稿。" };
}
