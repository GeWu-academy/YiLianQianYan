import { useState } from "react";
import { ArrowDown, ArrowUp, Pin, Settings2 } from "lucide-react";
import { Link } from "react-router-dom";
import { DESKTOP_APPS } from "../../components/layout/desktopApps";
import { Button, Modal } from "../../components/ui";
import WorkspaceIcon from "../../components/ui/WorkspaceIcon";
import { moveFavorite, readFavorites } from "./desktopHomeModel";

const apps = DESKTOP_APPS.filter(app => app.to !== "/desktop");
const ids = apps.map(app => app.id);
const favoritesKey = "yilian.desktop.favoriteApps.v1";

function FavoriteEditor({ saved, onSave, onClose }: { saved: string[]; onSave: (ids: string[]) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState("");
  const order = [...draft, ...ids.filter(id => !draft.includes(id))];

  function save() {
    try {
      localStorage.setItem(favoritesKey, JSON.stringify(draft));
      onSave(draft);
    } catch { setError("无法保存到本机，请重试。"); }
  }

  return <Modal open title="整理常用入口" onClose={onClose} footer={<>
    <Button variant="secondary" onClick={onClose}>取消</Button><Button onClick={save}>保存</Button>
  </>}>
    <p className="desktop-favorite-help">勾选要放在桌面的应用，用箭头调整显示顺序。</p>
    <ul className="desktop-favorite-options">{order.map(id => {
      const app = apps.find(item => item.id === id)!;
      const index = draft.indexOf(id);
      return <li key={id}>
        <label><input type="checkbox" checked={index >= 0} onChange={event => {
          setDraft(event.target.checked ? [...draft, id] : draft.filter(item => item !== id));
        }} /><WorkspaceIcon name={app.workspaceIcon} size={22} variant="color" /><span>{app.label}</span></label>
        {index >= 0 && <div className="desktop-order-buttons">
          <button type="button" aria-label={"前移" + app.label} disabled={index === 0} onClick={() => setDraft(moveFavorite(draft, id, -1))}><ArrowUp size={15} /></button>
          <button type="button" aria-label={"后移" + app.label} disabled={index === draft.length - 1} onClick={() => setDraft(moveFavorite(draft, id, 1))}><ArrowDown size={15} /></button>
        </div>}
      </li>;
    })}</ul>
    {error && <p role="alert">{error}</p>}
  </Modal>;
}

export default function DesktopFavorites() {
  const [favorites, setFavorites] = useState(() => readFavorites(localStorage.getItem(favoritesKey), ids));
  const [editing, setEditing] = useState(false);
  return <section aria-label="常用" className="desktop-favorites">
    <div className="desktop-group-heading"><h2><Pin size={15} aria-hidden="true" />常用</h2>
      <button type="button" className="desktop-group-action" aria-haspopup="dialog" onClick={() => setEditing(true)}><Settings2 size={13} />整理常用入口</button>
    </div>
    <div className="desktop-icons">{favorites.map(id => {
      const app = apps.find(item => item.id === id)!;
      return <Link key={id} to={app.to} className="desktop-app-icon" title={app.label}>
        <span className="desktop-app-art">{id === "chat"
          ? <img className="desktop-companion-icon" src="/favicon.png" width={44} height={44} alt="" draggable={false} />
          : <WorkspaceIcon name={app.workspaceIcon} size={40} variant="color" />}</span>
        <span>{id === "chat" ? "和小涟聊天" : app.label}</span>
      </Link>;
    })}</div>
    {!favorites.length && <p className="desktop-feed-message">还没有固定入口。</p>}
    {editing && <FavoriteEditor saved={favorites} onClose={() => setEditing(false)} onSave={next => { setFavorites(next); setEditing(false); }} />}
  </section>;
}
