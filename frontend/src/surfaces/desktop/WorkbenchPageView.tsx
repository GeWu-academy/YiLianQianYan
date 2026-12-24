import {gameRoomShelf} from "./gameLibrary";
import {Button} from "../../components/ui";
import MediaDesk from "./MediaDesk";
import {sceneForPage} from "./sceneLayout";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Scan, Settings2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCover, type Card, type DesktopPage, type Group, type Snapshot } from "./desktopWorkbenchApi";
import { DESKTOP_ROWS, desktopTracks, isMediaCard } from "./workbenchGrid";
import { useIconHint } from "./useIconHint";
import GridView, { type IconOccupancy } from "./WorkbenchGridView";
import type { DropIntoGrid } from "./workbenchGridDrop";
import { useWorkbenchCardMove } from "./useWorkbenchCardMove";
import {WidgetMaterial} from "./MotionWall";
import type {WallState} from "./motionWallModel";
import WorkbenchScrollControls from "./WorkbenchScrollControls";
import { toolbarPosition } from "./workbenchToolbar";

// Menu, hover and drag previews change independently of the desktop cards.
// Reuse their rendered grid and forward actions to the latest page handlers.
const WorkbenchGridView = memo(GridView);
function useGridAction<T extends unknown[]>(action: (...args: T) => void) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  return useCallback((...args: T) => latest.current(...args), []);
}

function PageCover({ scope, id }: { scope: string; id?: string }) {
  const [image, setImage] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let url: string | undefined;
    void getCover(scope, id)
      .then((value) => {
        if (alive) {
          url = value;
          setImage(value);
        } else URL.revokeObjectURL(value);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [scope, id]);
  // Reserve the cover's normal footprint before the page restores its scroll position.
  // A transparent placeholder must leave the underlying Windows desktop clickable.
  const ready = id && image && !failed;
  return <div className="dw-cover" style={ready ? undefined : { background: "transparent" }}
    data-desktop-region={ready ? "" : undefined}>
    {!id || failed
      ? <p className="dw-cover-status" data-desktop-region="">封面不可用</p>
      : image && <img src={image} alt="" onError={() => setFailed(true)} />}
  </div>;
}

interface PageViewProps {
  motion:boolean;
  gap?: number;
  wall: WallState;
  page: DesktopPage | undefined;
  edgePages: DesktopPage[];
  onSelect: (id: string) => void;
  systemIcons: boolean;
  snapshot: Snapshot;
  editing: boolean;
  visible: boolean;
  busy: boolean;
  offline: boolean;
  columns: number;
  onColumns: (count: number) => void;
  onMove: (page: DesktopPage) => void;
  onPageDrop: (card: Card, pageId: string, sourceId: string, gridId?: string) => void;
  onCollect: DropIntoGrid;
  onPageHover: (pageId: string | null) => void;
  onConfigure: (card: Card, slot?: string, click?: React.MouseEvent) => void;
  onGroup: (group: Group) => void;
  onOpen: (card: Card) => void;
  onNotice: (message: string) => void;
}
export default function WorkbenchPageView({
  gap,
  motion,
  wall,
  page,
  edgePages,
  onSelect,
  systemIcons,
  snapshot,
  editing,
  visible,
  busy,
  offline,
  columns,
  onColumns,
  onMove,
  onPageDrop,
  onCollect,
  onPageHover,
  onConfigure,
  onGroup,
  onOpen,
  onNotice,
}: PageViewProps) {
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set());
  const hint = useIconHint(page?.id, editing, visible);
  const [avoidance,setAvoidance] = useState<IconOccupancy>();
  const [reading,setReading] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const pageFocus = useRef(new Map<string, string>());
  const scrollPositions = useRef(new Map<string, number>());
  const scene=sceneForPage(page)?.id;
  const linkedShelf=editing?undefined:gameRoomShelf(page,edgePages);
  const media=linkedShelf?"arcade":!editing && (scene==="album"||scene==="arcade"||scene==="music")?scene:undefined;
  const id = page?.id;
  const density = page?.density;
  const move = useWorkbenchCardMove({
    page, pages: edgePages, columns, snapshot, editing, busy: busy || offline, scroll, avoidance: systemIcons ? avoidance : undefined,
    onSelect, onMove, onDrop: onPageDrop, onCollect, onHover: onPageHover, onNotice,
  });
  useEffect(()=>{if (!editing) setAvoidance(undefined);},[editing]);
  async function measureOccupancy() {
    setReading(true);
    try {
      const window = getCurrentWindow();
      const [areas,origin,scale] = await Promise.all([
        invoke<IconOccupancy["areas"]>("desktop_organizer_occupancy"),window.innerPosition(),window.scaleFactor(),
      ]);
      setAvoidance({areas,origin,scale});
      onNotice(`已读取 ${areas.length} 个原生图标占位。移动卡片时会避开这些位置。`);
    } catch (error) {setAvoidance(undefined);onNotice(String(error));}
    finally {setReading(false);}
  }
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel) return;
    const measure = () => {
      const css = getComputedStyle(panel);
      const width = panel.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const height = panel.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
      if (width <= 0 || height <= 0) return;
      const tracks = desktopTracks(width, height, gap || (density === "compact" ? 5 : 6), density === "compact");
      onColumns(tracks.columns);
      panel.dataset.gridPage = String(!tracks.preview && !page?.cover_id && !page?.groups.length);
      panel.style.setProperty("--dw-cell", tracks.cell + "px");
      panel.style.setProperty("--dw-gap", tracks.gap + "px");
      panel.style.setProperty("--dw-rows", String(DESKTOP_ROWS));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [id, density, gap, onColumns, page?.cover_id, page?.groups.length]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    const board = pane?.parentElement;
    const bar = board?.querySelector<HTMLElement>(".dw-finish");
    if (!editing || !pane || !board || !bar) return;
    const place = () => {
      const obstacles = Array.from(board.querySelectorAll(
        "[data-card], .dw-group-heading, .dw-cover, .dw-avoidance, .dw-scroll-controls, .dw-page-rail"
      ), element => element.getBoundingClientRect());
      const {x, top} = toolbarPosition(board.clientWidth, board.clientHeight, bar.getBoundingClientRect(), obstacles);
      bar.style.left = x + "px";
      bar.style.top = top + "px";
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(bar);
    size.observe(pane);
    pane.addEventListener("scrollend", place);
    return () => {
      size.disconnect();
      pane.removeEventListener("scrollend", place);
    };
  }, [id, editing, columns, page?.cards, density, gap]);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel || !id) return;
    const top = scrollPositions.current.get(id) ?? 0;
    const focused = pageFocus.current.get(id);
    panel.scrollTop = top;
    const applied = panel.scrollTop;
    if (!focused && applied >= top) return;
    const frame = requestAnimationFrame(() => {
      if (!panel.isConnected || panel.dataset.page !== id || panel.scrollTop !== applied) return;
      // Retry only if the first layout clamped the offset before columns were measured.
      if (applied < top) panel.scrollTop = top;
      if (!focused) return;
      const card = [...panel.querySelectorAll<HTMLElement>("[data-card]")].find((el) => el.dataset.card === focused);
      card?.querySelector<HTMLElement>("button:not([disabled])")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [id]);
  // A crowded desktop can only fit a new widget below the fold. Reveal the
  // addition without changing the scroll position on reload or on page switch.
  const priorPage=useRef(page);
  useLayoutEffect(()=>{
    const before=priorPage.current;
    priorPage.current=page;
    if(!page||page.id!==before?.id||page.cards.length<=before.cards.length)return;
    const added=page.cards.find(c=>(isMediaCard(c.kind)||c.id.startsWith("collection-"))&&!before.cards.some(old=>old.id===c.id));
    if(!added)return;
    const node=Array.from(scroll.current?.querySelectorAll<HTMLElement>("[data-card]")??[]).find(el=>el.dataset.card===added.id);
    node?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[page]);
  const moveCard = useGridAction(onMove);
  const beginMove = useGridAction(move.begin);
  const configureCard = useGridAction(onConfigure);
  const openCard = useGridAction(onOpen);
  const grid = (groupId: string | null) =>
    page && (
      <WorkbenchGridView
        key={page.id + ":" + (groupId ?? "")}
        page={page}
        groupId={groupId}
        snapshot={snapshot}
        columns={columns}
        editing={editing}
        visible={visible}
        motion={motion}
        busy={busy || offline}
        avoidance={systemIcons ? avoidance : undefined}
        onMove={moveCard}
        onBeginMove={beginMove}
        onConfigure={configureCard}
        onOpen={openCard}
        onNotice={onNotice}
      />
    );
  const coverId = page?.cover_id && snapshot.catalog.covers.some(cover => cover.id === page.cover_id)
    ? page.cover_id : undefined;
  return (<>
    <WidgetMaterial.Provider value={wall}>
    <div
      key={id}
      ref={scroll}
      data-media={media}
      data-page={page?.id}
      data-desktop-scroll=""
      tabIndex={-1}
      className="dw-scroll"
      onPointerOver={hint.hover}
      onPointerOut={hint.leave}
      onPointerLeave={hint.clear}
      onScroll={(e) => {
        if (page) scrollPositions.current.set(page.id, e.currentTarget.scrollTop);
      }}
      onFocusCapture={(e) => {
        const article = e.target.closest<HTMLElement>("[data-card]");
        const id = article?.dataset.card;
        if (page && id) pageFocus.current.set(page.id, id);
        hint.focus(e.target);
      }}
      onBlurCapture={hint.clear}
    >
      {page?.cover_id && <PageCover key={snapshot.scope + ":" + coverId} scope={snapshot.scope} id={coverId} />}
      {page && (
        <>
          {media&&<MediaDesk kind={media} page={linkedShelf??page} companion={linkedShelf?page:undefined} snapshot={snapshot} visible={visible} motion={motion} busy={busy||offline} onMove={moveCard} onOpen={openCard}/>}
          {!linkedShelf&&grid(null)}
          {page.groups.map((group) => {
            const collapsed = !editing && closedGroups.has(group.id);
            return (
              <section key={group.id} className="dw-group">
                <div className="dw-group-heading" data-desktop-region="">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    disabled={editing}
                    onClick={() =>
                      setClosedGroups((previous) => {
                        const next = new Set(previous);
                        if (next.has(group.id)) next.delete(group.id);
                        else next.add(group.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight size={15} className={!collapsed ? "dw-chevron-open" : undefined} />
                    {group.name}
                  </button>
                  {editing && (
                    <button type="button" className="dw-icon" aria-label={`设置分组${group.name}`} onClick={() => onGroup(group)}>
                      <Settings2 size={14} />
                    </button>
                  )}
                </div>
                {!collapsed && grid(group.id)}
              </section>
            );
          })}
        </>
      )}
    </div>
    </WidgetMaterial.Provider>
    <WorkbenchScrollControls key={`scroll-${id}`} panel={scroll} />
    {editing && systemIcons && navigator.userAgent.includes("Windows") && <details className="dw-avoidance" data-desktop-region="">
      <summary aria-label="摆放选项" title="摆放选项"><Scan size={16} aria-hidden="true" /></summary>
      <Button size="sm" variant="secondary" disabled={reading || busy} onClick={()=>void measureOccupancy()}>
        {avoidance ? "刷新原生图标占位" : "避让原生图标"}
      </Button>
      {avoidance && <Button size="sm" variant="ghost" onClick={()=>setAvoidance(undefined)}>关闭避让</Button>}
    </details>}
    {hint.bubble}
    {move.overlay}
  </>);
}
