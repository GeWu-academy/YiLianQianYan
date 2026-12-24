import { useState } from "react";
import { ArrowDown, ArrowUp, LayoutGrid, SlidersHorizontal } from "lucide-react";
import { Link } from "react-router-dom";
import { DESKTOP_APPS } from "../../components/layout/desktopApps";
import DesktopGlyph from "./DesktopGlyph";
import { Button, Modal, showToast } from "../../components/ui";
import WorkspaceIcon from "../../components/ui/WorkspaceIcon";
import { favoritesKey, moveFavorite, readFavorites } from "./desktopHomeModel";

const apps = DESKTOP_APPS.filter(app => app.to !== "/desktop");
const ids = apps.map(app => app.id);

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
    <p className="desktop-favorite-help">勾选常用应用，用箭头调整顺序，也可以直接在桌面拖动图标。</p>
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
  const [dragged,setDragged] = useState<string>();
  const [target,setTarget] = useState<string>();
  const finish = () => {setDragged(undefined);setTarget(undefined);};
  const reorder = (id: string, to: number) => {
    const next = moveFavorite(favorites,id,to-favorites.indexOf(id));
    if (next === favorites) return;
    try {
      localStorage.setItem(favoritesKey,JSON.stringify(next));
      setFavorites(next);
      showToast("已移动"+apps.find(item=>item.id===id)!.label+"到第 "+(to+1)+" 位","success");
    } catch { showToast("未能保存应用顺序","error"); }
  };
  return <section aria-label="常用" className="desk-panel desktop-favorites">
    <div className="desktop-group-heading"><h2><LayoutGrid size={18} aria-hidden="true" />常用应用</h2>
      <button type="button" className="desktop-group-action" aria-haspopup="dialog" aria-label="整理常用入口" title="添加或整理常用入口" onClick={() => setEditing(true)}><SlidersHorizontal size={15} />自定义</button>
    </div>
    <div className="desktop-icons">{favorites.map((id,i) => {
      const app = apps.find(item => item.id === id)!;
      return <Link key={id} to={app.to} className="desktop-app-icon" draggable
        title={app.label+" · 拖动排序，也可用 Alt + ← / → 移动"}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        data-dragging={dragged===id} data-target={target===id && dragged!==id}
        onKeyDown={event=>{
          if(event.altKey && (event.key==="ArrowLeft" || event.key==="ArrowRight")){
            event.preventDefault(); reorder(id, i+(event.key==="ArrowLeft"?-1:1));
          }
        }}
        onDragStart={event=>{
          event.dataTransfer.clearData();
          event.dataTransfer.setData("application/x-yilian-favorite",id);
          event.dataTransfer.effectAllowed="move"; setDragged(id);
        }}
        onDragOver={event=>{
          if (!dragged) return;
          event.preventDefault(); event.dataTransfer.dropEffect="move"; setTarget(id);
        }}
        onDrop={event=>{
          if(!dragged) return;
          event.preventDefault(); reorder(dragged,i); finish();
        }} onDragEnd={finish}>
        <span className="desktop-app-art"><DesktopGlyph id={id} fallback={app.workspaceIcon}/></span>
        <span>{id==="chat"?"和小涟聊天":app.label}</span>
      </Link>;
    })}</div>
    {!favorites.length && <p className="desktop-feed-message">还没有固定入口。</p>}
    {editing && <FavoriteEditor saved={favorites} onClose={() => setEditing(false)} onSave={next => { setFavorites(next); setEditing(false); }} />}
  </section>;
}
