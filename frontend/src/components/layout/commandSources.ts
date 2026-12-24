import { listChatHistory } from "../../api/conversations";
import { listWorkspaces } from "../../api/workspaces";
import { listSkills } from "../../api/plugins";
import { listAgents } from "../../api/tasks";
import { historyDestination } from "../../surfaces/desktop/desktopHomeModel";
import { settingShortcuts } from "../../features/settings/model/settingsSearch";

export const localSources = {
  chat: async ()=>(await listChatHistory()).map(row=>({
    updatedAt:row.updated_at, waiting:row.run_status==="waiting_input" || row.run_status==="waiting_approval",
    id:row.id,title:row.title||"未命名对话",to:historyDestination(row),group:"对话",
    description:row.run_status==="waiting_input"?"等你回答":row.run_status==="waiting_approval"?"待审批":"对话",
    keywords:["会话","聊天",...(row.run_status==="waiting_input"||row.run_status==="waiting_approval"?["待处理"]:[])],
  })),
  workspaces: async ()=>{
    const result=await listWorkspaces();if(!result.ok)throw new Error(result.error);
    return result.data.filter(row=>row.status==="active").map(row=>({
      updatedAt:row.updated_at, id:row.id,title:row.name,to:"/workspaces/"+encodeURIComponent(row.id),description:"空间",group:"空间",keywords:["工作区"],
    }));
  },
  settings: async ()=>settingShortcuts.map(row=>({
    id:row.id, title:row.label, group:"设置", description:"设置 · "+row.description, keywords:[row.keywords,row.id],
    to:row.id==="autostart" ? "/settings?find=autostart" : "/settings?section="+encodeURIComponent(row.id),
  })),
  agents: async ()=>{
    const result=await listAgents();if(!result.ok)throw new Error(result.error);
    return result.data.filter(row=>row.enabled).map(row=>({
      id:row.id,title:row.name,to:"/agents?agent="+encodeURIComponent(row.id),description:"智能体",group:"智能体",keywords:["角色",row.id],
    }));
  },
  capabilities: async ()=>{
    const result=await listSkills();if(!result.ok)throw new Error(result.error);
    return result.data.map(row=>({
      id:row.name,title:row.display_name||row.name,to:"/capabilities?category=skill&skill="+encodeURIComponent(row.name),
      description:row.triggers?.some(t=>t.active)?"技能 · 自动触发":"技能",group:"技能",keywords:["skill",row.name],
    }));
  },
};
