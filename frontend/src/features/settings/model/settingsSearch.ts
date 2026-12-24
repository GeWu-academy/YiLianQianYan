import presets from "../canvas/settingPresets.json";

const keywords: Record<string, string> = {
  autostart: "开机启动 开机自启 开机自动启动 登录启动 自启 随系统启动 autostart startup",
  proactive: "主动助手 小涟 主动设置 复盘 跟进 免打扰",
  spaces: "工作空间 项目 文件夹 文档",
  model: "聊天 回答 接入 连接模型 模型设置 切换模型 配置模型 API Key 密钥 厂商",
  appearance: "主题 换壁纸 颜色 字体 界面字号 布局密度 紧凑模式 紧凑布局 卡片间距 行距 行高 背景 夜间 深色 白天",
  stt: "说话 说给小涟听 听写 识别声音 麦克风 录音",
  tts: "读给我听 朗读 听回答 声音 音色",
  permissions: "询问我 同意 允许 授权 文件 访问 确认",
  embedding: "资料库 搜资料 找相似内容",
  navigation: "侧边栏 菜单 图标 左边",
  "resource-policy": "后台 运行慢 内存 速度 电量",
};

export const managementSettings = [
  { id: "proactive", label: "主动陪伴", description: "交流风格、关注范围和安静时段", path: "/proactive?settings=1" },
  { id: "profile", label: "个人资料与初始化", description: "修改小涟对你的称呼和交流习惯", path: "/setup?profile=1" },
  { id: "account", label: "账号", description: "查看或切换账号", path: "/account" },
  { id: "sync", label: "同步", description: "在设备之间同步数据", path: "/account?section=sync" },
  { id: "privacy", label: "数据与隐私", description: "查看数据范围和导出选项", path: "/account?section=privacy" },
  { id: "memory", label: "记忆", description: "查看或更正小涟记住的事", path: "/memory" },
  { id: "browser", label: "浏览器", description: "打开网页和站点", path: "/browser" },
  { id: "automations", label: "定时任务", description: "设置提醒和重复运行的任务", path: "/automations" },
  { id: "tasks", label: "任务画布", description: "查看任务和执行步骤", path: "/tasks" },
  { id: "spaces", label: "空间", description: "整理项目和文档", path: "/workspaces" },
];

interface SettingDestination {
  id: string;
  label: string;
  description: string;
  path?: string;
}

const destinations: SettingDestination[] = [
  ...presets,
  { id: "autostart", label: "开机自启动", description: "登录 Windows 后自动打开忆涟千言" },
  { id: "learning-review", label: "任务自优化", description: "让小涟从任务经验和验收结果改进方法" },
  { id: "workspace-services", label: "空间模型", description: "为一个空间选择专用模型" },
  { id: "resource-policy", label: "运行资源", description: "调整后台运行和资源用量" },
  ...managementSettings,
];

export const settingShortcuts = destinations.filter(item => !item.path && item.id !== "permissions")
  .map(item => ({...item, keywords: keywords[item.id] ?? ""}));

export function matchingSettings(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!terms.length) return [];
  return destinations.filter(item => {
    const words = [item.label, item.description, keywords[item.id] ?? ""].join(" ").toLowerCase();
    return terms.every(term => words.includes(term));
  });
}
