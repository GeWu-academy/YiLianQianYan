import type {ChatReading,ChatRow,MountRules,SoftwareRegistration,SoftwareSession,SoftwareCapabilityEvidence,SoftwareMonitorStatus} from "../../api/software";
export const emptyRules:MountRules={revision:0,conversations:[],block_actions:false,block_monitor:false,block_send:false};
export function profileFor(app:SoftwareRegistration){
 const exe=app.executable.toLowerCase().split(/[\\/]/).pop()??"";
 if(app.adapter==="wechat")return "聊天";
 if(/^(chrome|msedge|firefox|brave|opera)\.exe$/.test(exe))return "浏览器";
 if(/^(excel|et|scalc)\.exe$/.test(exe))return "表格";
 if(/^(winword|wps|acrord32|acrobat|notepad|swriter)\.exe$/.test(exe))return "文档";
 if(exe==="explorer.exe")return "文件管理";
 if(/^(code|devenv|idea64|pycharm64)\.exe$/.test(exe))return "开发工具";
 return "通用窗口";
}
export const profileHints:Record<string,string>={
 "聊天":"核对群名、发言人与消息，草稿单独保留。",
 "浏览器":"优先核对页面标题、链接、按钮和表单字段。",
 "表格":"查看表格单元格、行列标签与当前选区。",
 "文档":"查看标题、文本范围和编辑区。",
 "文件管理":"查看当前目录、文件列表和选中项。",
 "开发工具":"查看编辑区、错误列表和命令入口。",
 "通用窗口":"查看可用的按钮、列表与输入框。",
};
export function chatRows(chat:ChatReading):ChatRow[]{
 return chat.rows?.length?chat.rows:chat.messages.map(text=>({text,kind:"other",sender:null,time:null,direction:null,bounds:null}));
}
export function excerpt(title:string,rows:ChatRow[],chosen:number[]){
 const lines=rows.flatMap((row,i)=>chosen.includes(i)&&row.kind!=="separator"&&row.text.trim()?
  [[row.time,row.sender||"发言人待核对",row.text.trim()].filter(Boolean).join(" · ")]:[]);
 return lines.length?[title,...lines].join("\n"):"";
}
export type TaskProof={name:string;status:string;detail:string;at?:number|null};
export function proofs(app:SoftwareRegistration,s:SoftwareSession,rules:MountRules,e?:SoftwareCapabilityEvidence,monitor?:SoftwareMonitorStatus):TaskProof[]{
 const active=s.state==="active",wx=app.adapter==="wechat",w=s.window;
 const match=e?.session_id===s.id&&e.generation===s.generation?e.entries:[];
 const get=(dim:string)=>match.find(v=>v.dimension===dim);
 const m=monitor?.session_id===s.id?monitor:undefined;
 const live=active&&app.allow_observe&&!rules.block_monitor&&m?.content_state==="watching";
 const read=wx?live&&m?.reading_chat:active&&app.allow_observe&&get("perceive")?.status==="verified";
 const alert=m?.latest?.kind==="wechat_messages_received"?m.latest:undefined;
 const bg=get("background_interaction"),op=get("operate");
 const rows:TaskProof[]=[
  {name:"连接原窗口",status:active&&get("discover_launch")?.status==="verified"?"已核对":active?"已连接":"已暂停",detail:"PID "+w.identity.pid+" · "+w.identity.class_name,at:get("discover_launch")?.observed_at},
  {name:"显示窗口",status:!w.visible?"已隐藏":w.minimized?"已最小化":w.mode==="virtual"?"后台桌面":w.mode==="isolated"?"独立桌面":"可见",detail:!w.visible?"从托盘恢复后再核验。隐藏不代表进程已退出。":w.focused?"窗口已获得焦点。":"焦点不在此窗口。"},
  {name:wx?"读取当前会话":"识别界面控件",status:!app.allow_observe||wx&&!app.allow_content?"需授权":read?"已读取":"待检查",detail:read?"只证明本次读取成功。":"点只读检查，不执行输入或点击。",at:wx?m?.checked_at:get("perceive")?.observed_at},
  {name:wx?"发现新消息":"监测内容变化",status:rules.block_monitor||!active?"已暂停":!live?"未在观察":wx?(alert?"有历史记录":"等待新消息"):"监测中",detail:alert?"仅为最近事件，切换窗口或会话后需再次确认。":live?"等待启动后出现的新内容，首次读取不算新事件。":"检查监管开关和正文许可。",at:alert?.observed_at},
  {name:"操作并回读控件",status:rules.block_actions||rules.conversations.length?"规则限制":!app.allow_actions?"需授权":op?.status==="verified"?"已核对":"未测试",detail:"以操作后的控件值为准，检查不会代替你执行操作。",at:op?.observed_at},
  {name:"后台操作",status:rules.block_actions||rules.conversations.length?"规则限制":bg?.source==="background_control"&&bg.status==="verified"?"已核对":bg?.source==="background_uia"?"仅读取":"未测试",detail:"进程存活和系统通知无法证明后台可操作。",at:bg?.observed_at}
 ];
 if(wx)rows.push({name:"发送并核实",status:rules.block_send||rules.block_actions?"已禁止":"逐次确认",detail:"仅在主桌面核对目标与正文，真实发送另行授权。自检不发消息。"});
 return rows;
}
