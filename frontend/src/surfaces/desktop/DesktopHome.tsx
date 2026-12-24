import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, LayoutGrid, PanelsTopLeft, Plus, Settings2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import ProgramIcon from "./ProgramIcon";
import { Button } from "../../components/ui";
import type { RunningProgram } from "./desktopWorkbenchApi";
import { attachSoftware, listSoftware, saveSoftware, type SoftwareSnapshot } from "../../api/software";
import { listWorkspaces, type Workspace } from "../../api/workspaces";
import SoftwareRegistrationDialog from "../../features/software/SoftwareRegistrationDialog";
import { emptySoftwareDraft, softwareError, validateSoftwareDraft } from "../../features/software/softwareForm";
import { softwareSessionActive } from "../../features/software/softwarePolicy";
import DesktopStart from "./DesktopStart";
import DesktopAgenda from "../../features/today/DesktopAgenda";
import type { Preferences } from "../../features/today/day";
import { panelFromSearch, type DesktopSettingsTab } from "./desktopPersonalization";
import DesktopPageTabs from "./DesktopPageTabs";
import DesktopFavorites from "./DesktopFavorites";
import DesktopRecent, { DesktopPending, useDesktopHistory } from "./DesktopRecent";
import { getWindowState, setWorkbenchOpen } from "./desktopWorkbenchApi";
import "./desktopHome.css";

const DesktopSettingsDialog = lazy(() => import("./DesktopSettingsDialog"));

export default function DesktopHome() {
  const history=useDesktopHistory();
  const [preferences, setPreferences] = useState<Preferences>();
  const desktopSurface = useRef<HTMLElement>(null);
  const [params,setParams] = useSearchParams();
  const panel = params.get("panel");
  const selectedPanel = panelFromSearch(panel);
  const windowsDesktop = Boolean(window.__TAURI_INTERNALS__ && navigator.userAgent.includes("Windows"));
  const openPanel = (id:DesktopSettingsTab) => {
    const next = new URLSearchParams(params); next.set("panel",id); setParams(next,{replace:Boolean(selectedPanel)});
  };
  const closePanel = () => {
    setDialog(null);
    if (panel) { const next = new URLSearchParams(params); next.delete("panel"); setParams(next,{replace:true}); }
  };
  const [data, setData] = useState<SoftwareSnapshot>();
  const [problem, setProblem] = useState("");
  const [dialog, setDialog] = useState<"add" | "settings" | null>(null);
  const [draft, setDraft] = useState(emptySoftwareDraft);
  const [projects, setProjects] = useState<Workspace[]>([]);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [cardsOpen, setCardsOpen] = useState<boolean>();
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState("");

  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const next = await listSoftware();
      if (request === sequence.current) { setData(next); setProblem(""); }
    } catch (error) {
      if (request === sequence.current) setProblem(softwareError(error));
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("yilian:profile-transition", refresh);
    return () => {
      ++sequence.current;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("yilian:profile-transition", refresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (!windowsDesktop) return;
    let active = true;
    const sync = () => void getWindowState().then(state => {
      if (active) { setCardsOpen(state.open); setCardError(""); }
    }).catch(error => { if (active) setCardError(softwareError(error)); });
    sync();
    window.addEventListener("focus", sync);
    const stop = import("@tauri-apps/api/event").then(({listen}) => listen("desktop-workbench:changed", sync));
    return () => { active = false; window.removeEventListener("focus", sync); void stop.then(off=>off()).catch(()=>{}); };
  }, [windowsDesktop]);
  async function toggleCards() {
    setCardBusy(true); setCardError("");
    try {
      const current = await getWindowState();
      await setWorkbenchOpen(!current.open);
      setCardsOpen((await getWindowState()).open);
    } catch (error) { setCardError(softwareError(error)); }
    finally { setCardBusy(false); }
  }
  useEffect(() => {
    if (dialog !== "add") return;
    let active = true;
    void listWorkspaces().then(result => {
      if (!active) return;
      if (result.ok) setProjects(result.data); else setSaveError(result.error);
    });
    return () => { active = false; };
  }, [dialog]);
  async function add(selected?:RunningProgram) {
    const input = validateSoftwareDraft(draft);
    if (!input.value) { setSaveError(input.error ?? "请核对软件路径"); return; }
    setSaving(true);
    try {
      const saved=await saveSoftware({ ...input.value, workspace_id: input.value.workspace_id || null });
      setDialog(null);
      let connectionProblem="";
      if (selected?.identity) {
        try { await attachSoftware(saved.id,selected.identity,crypto.randomUUID()); }
        catch (error) { connectionProblem="已登记，未能连接窗口。"+softwareError(error); }
      }
      await refresh();
      if(connectionProblem)setProblem(connectionProblem);
    } catch (error) { setSaveError(softwareError(error)); }
    finally { setSaving(false); }
  }
  function openRegistration() {
    setDraft(emptySoftwareDraft());
    setSaveError("");
    setDialog("add");
  }
  return <main ref={desktopSurface} className="desktop-home" aria-labelledby="desktop-home-title">
    {data?.sessions.some(softwareSessionActive) && <DesktopPageTabs data={data} />}
    <div className="desktop-icon-board">
      <div className="desktop-icon-groups">
        <DesktopStart surface={desktopSurface} blocked={dialog!==null || Boolean(selectedPanel)} preferences={preferences}/>
        <DesktopPending history={history}/>
        <div className="desktop-summary">
          <DesktopRecent history={history} />
          <DesktopAgenda onPreferences={setPreferences}/>
        </div>
        <DesktopFavorites />
        <section aria-label="我的应用" className="desk-panel desktop-programs">
          <div className="desktop-group-heading"><h2><AppWindow size={16} aria-hidden="true" />我的应用</h2>
            <Link className="desktop-group-action" to="/software">管理应用</Link>
          </div>
          <div className="desktop-icons" data-empty={data?.registrations.length === 0}>
            {data?.registrations.map(app => {
              const active = data.sessions.filter(item => item.registration_id === app.id && softwareSessionActive(item));
              return <Link key={app.id} className="desktop-app-icon" to={"/desktop/apps/" + encodeURIComponent(app.id)}
                state={active.length === 1 ? { sessionId: active[0].id } : null}
                aria-label={app.name} title={app.name + (active.length ? " · 已连接窗口" : "")}>
                <span className="desktop-app-art"><ProgramIcon app={app} /></span><span>{app.name}</span>
                {active.length > 0 && <small className="desktop-app-connected">已连接</small>}
              </Link>;
            })}
            <button type="button" className="desktop-app-icon desktop-add-app" onClick={openRegistration} aria-haspopup="dialog">
              <span className="desktop-app-art"><Plus size={24} aria-hidden="true" /></span><span>添加软件</span>
            </button>
            {data?.registrations.length === 0 && <p className="desktop-feed-message">从运行中的窗口或开始菜单添加软件。</p>}
          </div>
          {!data && !problem && <p role="status" className="desktop-feed-message">正在读取已登记软件…</p>}
          {problem && <p role="alert" className="desktop-feed-message">{problem} <Button size="sm" variant="ghost" onClick={refresh}>重试</Button></p>}
        </section>
        <div className="desktop-home-tools">
            {windowsDesktop && <button type="button" disabled={cardBusy || cardsOpen===undefined} onClick={toggleCards} title="在 Windows 壁纸上显示或隐藏组件">
              <PanelsTopLeft size={15} />{cardsOpen ? "隐藏桌面组件" : "显示桌面组件"}
            </button>}
            <button type="button" onClick={() => windowsDesktop ? openPanel("widgets") : setDialog("settings")} aria-haspopup="dialog"><Settings2 size={15} />桌面设置</button>
          </div>
            {cardError && <p role="alert" className="desktop-card-error">{cardError}</p>}
        {windowsDesktop && <section aria-label="Windows 桌面美化" className="desktop-personalization">
          <h2>Windows 桌面美化</h2>
          <div className="desktop-personalization-actions">
            <button type="button" onClick={()=>openPanel("widgets")}><PanelsTopLeft size={19}/>组件外观与布局</button>
            <button type="button" onClick={()=>openPanel("icons")}><LayoutGrid size={19}/>整理桌面图标</button>
            <button type="button" onClick={()=>openPanel("folders")}><AppWindow size={19}/>桌面收纳格</button>
            <button type="button" onClick={()=>openPanel("theme")}><Settings2 size={19}/>Windows 壁纸</button>
          </div>
        </section>}
      </div>
    </div>
    {(dialog === "settings" || Boolean(selectedPanel)) && <Suspense fallback={<p role="status">正在打开桌面设置…</p>}>
      <DesktopSettingsDialog initialTab={selectedPanel ?? "widgets"} onTabChange={windowsDesktop ? openPanel : undefined} onClose={closePanel} />
    </Suspense>}
    {dialog === "add" && <SoftwareRegistrationDialog draft={draft} workspaces={projects} active={false} busy={saving}
      error={saveError} onDraft={setDraft} onSave={add} onClose={() => setDialog(null)} />}
  </main>;
}
