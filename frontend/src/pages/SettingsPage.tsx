import { lazy, Suspense, useEffect, useState } from "react";
import { ChevronRight, Fingerprint, HeartHandshake, Monitor, Mic, Palette, ShieldCheck, Volume2, UserRound } from "lucide-react";
import { managementSettings, matchingSettings, settingShortcuts } from "../features/settings/model/settingsSearch";
import { Input, Button } from "../components/ui";
import AutostartSetting from "../surfaces/desktop/AutostartSetting";
import { Link, useSearchParams } from "react-router-dom";
import PageShell from "../components/layout/PageShell";
import LearningReviewDialog from "../features/settings/sections/LearningReviewDialog";
import ResourcePolicyDialog from "../features/settings/sections/ResourcePolicyDialog";
import PluginSettingsDialog from "../features/settings/canvas/PluginSettingsDialog";
import SettingsEditorDialog from "../features/settings/editor/SettingsEditorDialog";
import WorkspaceServiceOverridesDialog from "../features/settings/editor/WorkspaceServiceOverridesDialog";
import { settingLabels, useSettingsSection, workspaceServicesSection } from "../features/settings/model/useSettingsSection";

const icons:Record<string,typeof Monitor> = {model:Monitor,stt:Mic,tts:Volume2,appearance:Palette,permissions:ShieldCheck,proactive:HeartHandshake,profile:UserRound,privacy:Fingerprint};
const personal = ["proactive","profile","privacy"];

function SettingLabel({id}:{id:string}){
  const Icon=icons[id];
  const info=managementSettings.find(row=>row.id===id) ?? settingShortcuts.find(row=>row.id===id);
  return <span className="setting-label">
    {Icon && <Icon size={18} aria-hidden="true"/>}
    <span>{settingLabels.get(id) ?? info?.label}<small>{id==="permissions"?"查看审批方式和已有的访问规则":info?.description}</small></span>
    <ChevronRight size={15} aria-hidden="true"/>
  </span>;
}
const SettingsCanvasPage = lazy(() => import("../features/settings/canvas/SettingsCanvasPage"));

interface SettingsGroupProps {
  title: string;
  sections: string[];
  onOpen: (id: string) => void;
  advanced?: boolean;
}

function SettingsGroup({ title, sections, onOpen, advanced }: SettingsGroupProps) {
  const Heading = advanced ? "h3" : "h2";
  return (
    <section className="settings-overview-group">
      <Heading>{title}</Heading>
      <div className="settings-overview-list">
        {sections.map((id) => id === "autostart" ? <AutostartSetting key={id}/> : (
          <button key={id} type="button" className="settings-overview-entry" aria-label={settingLabels.get(id)} onClick={() => onOpen(id)}>
            <SettingLabel id={id}/>
          </button>
        ))}
      </div>
    </section>
  );
}

export default function SettingsPage() {
  const { section, setSection, isCanvasView } = useSettingsSection();

  const [params] = useSearchParams();
  const focusStartup = params.get("find") === "autostart";
  const [query, setQuery] = useState(focusStartup ? "开机自启动" : "");
  useEffect(() => { setQuery(focusStartup ? "开机自启动" : ""); }, [focusStartup]);
  const searching = Boolean(query.trim());
  const matches = matchingSettings(query);

  if (isCanvasView) {
    return (
      <Suspense fallback={<PageShell title="设置"><p role="status">正在打开设置画布…</p></PageShell>}>
        <SettingsCanvasPage />
      </Suspense>
    );
  }

  return (
    <PageShell title="全局设置" maxWidth="dashboard" className="settings-overview" actions={
      <Link className="focus-ring-token rounded-md px-3 py-2 text-sm" to="/settings?view=canvas">查看设置画布</Link>
    }>
      <div className="settings-search-row">
        <Input type="search" aria-label="搜索设置" placeholder="搜索设置，例如：换壁纸、读给我听" value={query} onChange={event => setQuery(event.target.value)} />
        {searching && <Button variant="ghost" onClick={() => setQuery("")}>清除</Button>}
      </div>
      {searching ? <section aria-label="搜索结果" className="settings-overview-group">
        <h2 role="status">找到 {matches.length} 项设置</h2>
        <div className="settings-overview-list">{matches.map(item => item.id === "autostart" ? <AutostartSetting key={item.id}/> : item.path
          ? <Link className="settings-overview-entry" key={item.id} to={item.path}>{item.label}<small>{item.description}</small></Link>
          : <button type="button" className="settings-overview-entry" key={item.id} onClick={() => setSection(item.id)}>{item.label}<small>{item.description}</small></button>)}</div>
        {!matches.length && <p>试试“模型”“声音”或“壁纸”。</p>}
      </section> : <>
      <div className="settings-overview-grid">
        <SettingsGroup title="模型与语音" sections={["model", "stt", "tts"]} onOpen={setSection} />
        <SettingsGroup title="界面与权限" sections={["permissions", "appearance", "autostart"]} onOpen={setSection} />
      </div>
      <nav className="settings-overview-group mt-4" aria-label="个人与隐私">
        <h2>个人与隐私</h2>
        <div className="settings-personal-links">
          {managementSettings.filter(row=>personal.includes(row.id)).map(item=>
            <Link key={item.id} aria-label={item.label} className="settings-overview-entry" to={item.path}><SettingLabel id={item.id}/></Link>)}
        </div>
      </nav>
      <details className="settings-overview-more ui-disclosure">
        <summary>更多设置</summary>
        <div className="settings-overview-grid">
          <SettingsGroup title="工作与资源" sections={[workspaceServicesSection,"resource-policy","learning-review","navigation"]} onOpen={setSection} advanced />
          <SettingsGroup title="其他服务" sections={["search", "vision", "image", "embedding"]} onOpen={setSection} advanced />
          <SettingsGroup title="高级配置" sections={["model-pools", "agent", "compaction", "sandbox", "extensions"]} onOpen={setSection} advanced />
        </div>
        <nav aria-label="平台管理" className="settings-overview-group mt-4">
          <h3>平台管理</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {managementSettings.filter(item=>!personal.includes(item.id)).map(({label,path})=>
              <Link key={path} to={path} className="focus-ring-token rounded-md border border-[var(--border-soft)] px-3 py-2 text-left text-sm">{label}</Link>)}
          </div>
        </nav>
      </details></>}
      {section === "learning-review" ? <LearningReviewDialog onClose={() => setSection(null)} /> : section === "resource-policy" ? <ResourcePolicyDialog onClose={() => setSection(null)} /> : section === workspaceServicesSection
        ? <WorkspaceServiceOverridesDialog onClose={() => setSection(null)} />
        : section?.startsWith("plugin:")
        ? <PluginSettingsDialog key={section} nodeId={section} onClose={() => setSection(null)} />
        : <SettingsEditorDialog nodeKey={section} onClose={() => setSection(null)} />}
    </PageShell>
  );
}
