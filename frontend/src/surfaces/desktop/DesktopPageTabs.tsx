import type { MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AppWindow, LayoutGrid } from "lucide-react";
import type { SoftwareSnapshot } from "../../api/software";
import { softwareSessionActive } from "../../features/software/softwarePolicy";
import "./desktopHome.css";

export default function DesktopPageTabs({ data, selected, beforeLeave }: { data?: SoftwareSnapshot; selected?: string; beforeLeave?: () => Promise<boolean> }) {
  const navigate = useNavigate();
  async function leave(event: MouseEvent<HTMLAnchorElement>, path: string, state?: {sessionId: string} | null) {
    if (!beforeLeave || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (await beforeLeave()) navigate(path, {state});
  }
  const pages = data?.registrations.filter(app => app.id === selected || data.sessions.some(session =>
    session.registration_id === app.id && softwareSessionActive(session))) ?? [];
  return <nav className="desktop-page-tabs" aria-label="桌面页">
    <Link to="/desktop" onClick={event => void leave(event, "/desktop")} aria-current={!selected ? "page" : undefined}><LayoutGrid size={15} />图标页</Link>
    {pages.map(app => {
      const active = data!.sessions.filter(session => session.registration_id === app.id && session.state === "active");
      const path = "/desktop/apps/" + encodeURIComponent(app.id);
      const state = active.length === 1 ? {sessionId: active[0].id} : null;
      return <Link key={app.id} to={path} state={state} onClick={event => {
        if (selected === app.id) event.preventDefault();
        else void leave(event, path, state);
      }}
        aria-current={selected === app.id ? "page" : undefined}><AppWindow size={15} /><span>{app.name}</span></Link>;
    })}
  </nav>;
}
