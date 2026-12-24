export type ApprovalMode = "full_approval" | "partial_approval" | "full_access";
export type ThinkingMode = "standard" | "light" | "balanced" | "thinking" | "maximum";
import type { WorkspaceMode } from "../../types";
export type { WorkspaceMode } from "../../types";
export interface ChatRequestOptions { automatic_thinking?: boolean; model_profile_id?: string; agent_id?: string; thinking_mode?: ThinkingMode; workspace_mode?: WorkspaceMode; resource_ids?: string[] }
export function modeHint(text:string, mode:WorkspaceMode) {
  if (mode!=="chat" || /(?:只是|只想|不用|不要|如何|怎么|教我|能否|能不能|举例|假设|解释|是什么)/.test(text)) return;
  const action = /(?:安装|加载|使用|启用|配置).{0,10}(?:技能|skill)/i.test(text) ? "调用技能"
    : /(?:写入|保存到|创建|删除|修改|重命名|新建|编辑).{0,14}(?:文件|文档|目录|文件夹|\.(?:txt|md|py|docx|xlsx))/i.test(text) ? "操作文件"
    : /(?:运行|执行).{0,6}(?:命令|脚本|程序|测试)/.test(text) ? "执行命令"
    : /(?:上网|联网|打开网页|读取网页|抓取网页)/.test(text) ? "访问网页" : "";
  return action ? "聊天模式只提供文字回复。要"+action+"，可以切换到自动模式。" : undefined;
}

export const workspaceModes = [
  { value: "auto", label: "自动", description: "根据本轮需求选择交流、查阅或执行" },
  { value: "chat", label: "聊天", description: "交流、问答和方案讨论" },
  { value: "work", label: "工作", description: "在工作区执行与交付任务" },
  { value: "create", label: "创造", description: "创作内容与探索想法" },
] as const;
export const approvalModes = [
  { value: "full_approval", label: "完全审批", description: "每次操作都先征得你的批准。" },
  { value: "partial_approval", label: "部分审批", description: "常规操作直接执行，敏感或危险操作请求批准。" },
  { value: "full_access", label: "完全权限", description: "允许直接执行操作，已设置的禁止范围仍然生效。" },
] as const;
export const thinkingLevels: Record<ThinkingMode, { label: string; description: string }> = {
  standard: { label: "标准", description: "使用当前模型的常规响应设置" },
  light: { label: "轻度", description: "适合提取信息与简短判断" },
  balanced: { label: "适中", description: "适合比较方案与多步分析" },
  thinking: { label: "深度", description: "适合复杂推理与长任务" },
  maximum: { label: "最高", description: "为复杂任务分配更多推理资源" },
};
export function availableThinkingModes(provider: string, model: string): ThinkingMode[] {
  if (provider === "deepseek") {
    return /^(deepseek-flash|deepseek-v4-flash|deepseek-v4-pro)$/.test(model)
      ? ["standard", "light", "thinking", "maximum"]
      : ["standard", "thinking"];
  }
  if (provider === "openai" && /^(gpt-5|o[134](?:-|$))/.test(model)
      && !/-(pro|search)(-|$)|^o1-(mini|preview)/.test(model)) {
    return ["standard", "light", "balanced", "thinking"];
  }
  return ["standard"];
}
export function supportsThinking(provider: string, model: string): boolean {
  return availableThinkingModes(provider, model).length > 1;
}
export function adaptiveDepth(text:string,levels:ThinkingMode[],manual:ThinkingMode,automatic:boolean):ThinkingMode {
  if(!automatic)return levels.includes(manual)?manual:"standard";
  if(/快速回答|简单说|一句话|不要深度思考|简答|直接告诉我|只列名称|只给结论|(?:不用|不要|不必|无需|不需要)(?:详细|展开|细讲)/.test(text))return "standard";
  const complex=text.length>=280||/详细|详解|细讲|展开(?:说|讲|解释|说明|分析)|讲透|讲清楚|一步步|由浅入深|太简略|深入|深度|交叉验证|系统性|仔细核对|多角度|权衡|根因|复现|排查|论证|推导|团队协作|子代理|审查|对比分析|全面分析|分步验证|架构设计/.test(text);
  if(complex&&levels.includes("thinking"))return "thinking";
  if((complex||text.length>=140)&&levels.includes("balanced"))return "balanced";
  return "standard";
}

export function buildChatRequestOptions(profile: string, thinking: ThinkingMode, mode?: WorkspaceMode, agentId?: string, automatic?:boolean): ChatRequestOptions {
  return { ...(automatic ? {automatic_thinking:true} : {}), ...(profile ? { model_profile_id: profile } : {}), ...(agentId && !profile.startsWith("cli:") ? { agent_id: agentId } : {}), thinking_mode: thinking, ...(mode ? { workspace_mode: mode } : {}) };
}
