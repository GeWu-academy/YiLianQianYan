import {recordGameLaunch} from "./gameLibrary";
import {clearRemovedScenes,removalNote} from "./sceneRemoval";
import {chooseArrangement} from "./layoutSelection";
import {isWidget,addWidget} from "./deskWidgets";
import {isBlankPage,sceneForPage} from "./sceneLayout";
import {SceneDateProvider} from "./SceneWidgets";
import {useDesktopDecor} from "./useDesktopDecor";
import {useDesktopPageSync} from "./useWorkbenchSnapshot";
import {useWindowsStage} from "./WindowsStage";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useWorkbenchCloseRequest } from "./useWorkbenchCloseRequest";
import { RotateCcw } from "lucide-react";
import { ConfirmDialog, Modal } from "../../components/ui";
import {isConflict,openDesktopShortcut,openTarget,restoreLayout,saveLayout,setEditing,
  type Card,type DesktopPage,type Layout,type Monitor,type Snapshot} from "./desktopWorkbenchApi";
import { createGridCard, DESKTOP_COLUMNS, isShortcut, pageOnMonitor, updatePage, upsertCard, type PlacementAnchor } from "./workbenchGrid";
import { removeIcon } from "./surfaceIcons";
import { useSurfaceIcons } from "./useSurfaceIcons";
import WorkbenchShortcutPicker from "./WorkbenchShortcutPicker";
import WorkbenchCardSettings from "./WorkbenchCardSettings";
import { DesktopIconMenu, DesktopIconEditor } from "./DesktopIconActions";
import { desktopItemEvents, type Dialog } from "./desktopItemEvents";
import { IconTheme } from "./iconStyle";
import { GridContents } from "./WorkbenchLaunchGrid";
import { ApprovalList, DiscardLayoutDialog, WorkbenchCardDialog, WorkbenchGroupDialog, WorkbenchPageDialog } from "./WorkbenchEditDialogs";
import WorkbenchPageView from "./WorkbenchPageView";
import WorkbenchLibraryDialog from "./WorkbenchLibraryDialog";
import DesktopPageRail from "./DesktopPageRail";
import { FolderEntries } from "./DesktopVirtualFolders";
import WorkbenchMenu, { type MenuAction, type Point } from "./WorkbenchMenu";
import { cellAt, useWorkbenchGestures } from "./useWorkbenchGestures";
import { useDesktopShortcutDrop } from "./useDesktopShortcutDrop";
import { useWorkbenchCommand } from "./useWorkbenchCommand";
import { useDirectLayout } from "./useDirectLayout";
import { useShortcutScale } from "./useShortcutScale";
import { gridCollector, selectGridIcons, unpackToPage } from "./workbenchGridDrop";
import { appearanceStyle, useWorkbenchAppearance, type Appearance } from "./WorkbenchAppearance";
import DesktopModeHint from "./DesktopModeHint";
import WorkbenchEditBar from "./WorkbenchEditBar";
import { createDraft, editDraft, planPageTransfer, stepDraft, transferCard, type Draft, type HistoryDirection } from "./workbenchDraft";
import "./desktopWorkbench.css";
import "./desktopGlass.css";
import "./iconMotion.css";
import "./workbenchCardSettings.css";

export default function DesktopWorkbench({
  snapshot: raw,visible,monitors,monitorId,transportError,accept,refresh,loadShortcuts,shortcutError,
}: {
  snapshot: Snapshot;
  visible: boolean;
  monitors: Monitor[];
  monitorId: string | null;
  transportError: string;
  accept: (next: Snapshot) => void;
  refresh: () => Promise<void>;
  loadShortcuts: () => void;
  shortcutError: string;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { appearance, save: saveAppearance } = useWorkbenchAppearance(raw.scope);
  const [previewAppearance, setPreviewAppearance] = useState<Appearance | null>(null);
  const style = previewAppearance ?? appearance;
  const hasAppearanceChange = previewAppearance !== null && JSON.stringify(previewAppearance) !== JSON.stringify(appearance);
  const pageStorageKey = `yilian.desktop.page.${raw.scope}`;
  const [selected, setSelected] = useState(() => {
    const id=localStorage.getItem(pageStorageKey)??"";
    const saved=raw.layout.pages.find(p=>p.id===id);
    // A blank custom page can be selected and edited during the session.
    // On launch show the original desktop rather than restoring an empty host.
    return saved&&!saved.cards.length&&!saved.groups.length&&!saved.cover_id&&!sceneForPage(saved)&&!isBlankPage(saved)?"":id;
  });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{ point: Point; pageId?: string; at?: PlacementAnchor; create?:boolean; pageTools?:boolean } | null>(null);
  const [pageDropTarget, setPageDropTarget] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const { busy, setBusy, notice, setNotice, error, setError, alive, operation, action } = useWorkbenchCommand(refresh);
  const [columns,setColumns] = useState(DESKTOP_COLUMNS);
  const surface = useSurfaceIcons(raw,DESKTOP_COLUMNS,monitorId,monitors.map(m=>m.id),visible);
  const {snapshot, layout:screenLayout} = surface;
  function acceptLayout(next:Snapshot){surface.saved(next.layout);accept(next);}
  const direct = useDirectLayout(snapshot, acceptLayout, action, selectPage);
  const layout = draft?.layout ?? direct.pending ?? screenLayout;
  const monitorPages = pageOnMonitor(layout.pages, monitorId, monitors.map(m => m.id));
  const pages = draft ? layout.pages : monitorPages;
  const page = pages.find((p) => p.id === selected) ?? pages[0];
  const turnPages = page && !monitorPages.includes(page) ? pages.filter(p => p.monitor_id === page.monitor_id) : monitorPages;
  const shortcutScale = useShortcutScale(snapshot.scope, page?.id);
  const sourceId = dialog && "pageId" in dialog ? dialog.pageId : undefined;
  const sourcePage = sourceId ? layout.pages.find(item => item.id === sourceId) : page;
  const contextCard = (dialog?.kind === "cardSettings" || dialog?.kind === "gridContents" || dialog?.kind==="icon" || dialog?.kind==="iconEditor")
    ? sourcePage?.cards.find(c=>c.id===dialog.id) : undefined;
  useEffect(() => {
    if (sourceId && (!sourcePage || ((dialog?.kind==="icon" || dialog?.kind==="iconEditor") &&
      (!contextCard || (dialog.slot && !contextCard.shortcuts?.includes(dialog.slot)))))) {
      setDialog(null);
      setNotice("原来的页面已被移除，请在另一页添加。");
    }
  }, [sourceId, sourcePage, contextCard, dialog]);
  const layoutChanged = useMemo(
    () => !!draft && draft.original !== draft.layout && JSON.stringify(draft.original) !== JSON.stringify(draft.layout),
    [draft],
  );
  const dirty = layoutChanged || hasAppearanceChange;
  const conflict = !!draft && draft.base !== snapshot.revision;
  const editing = !!draft;
  const layer = useRef(false);
  const beforeEdit = useRef("");
  useDesktopPageSync(pageStorageKey, page?.id, editing, !!dialog||busy, selectPage);
  useEffect(() => () => {
    if (layer.current) void setEditing(false).catch(() => undefined);
  }, []);
  useWorkbenchCloseRequest(() => {
    if (busy) { setNotice("操作进行中，请稍后关闭"); return; }
    if (dirty) { setDialog({ kind: "close" }); return; }
    void closeWindow();
  }, setError);
  function selectPage(id: string) {
    setSelected(id);
    setNotice("");
    setError("");
  }
  async function begin(target?: Dialog) {
    await action(async () => {
      await setEditing(true);
      if (!alive.current) {
        await setEditing(false);
        return;
      }
      layer.current = true;
      beforeEdit.current = page?.id ?? "";
      setPreviewAppearance(null);
      const visibleLayout=displayPage && displayPage!==page?updatePage(screenLayout,displayPage.id,()=>displayPage):screenLayout;
      setDraft(createDraft(snapshot.revision,visibleLayout));
      if (target) setDialog(target);
    });
  }
  const leaveLayer = useCallback(async () => {
    try {
      await setEditing(false);
      layer.current = false;
    } catch {
      if (alive.current) setError("布局已退出编辑，窗口层级暂未恢复。重新打开工作台可重试。");
    }
  }, []);
  const leave = useCallback(async (discard = false) => {
    if (discard) setSelected(beforeEdit.current);
    setDialog(null);
    setPreviewAppearance(null);
    setDraft(null);
    setNotice("");
    setError("");
    await leaveLayer();
  }, [leaveLayer]);
  function cancel() {
    if (dirty) setDialog({ kind: "discard" });
    else void leave(true);
  }
  async function closeWindow(discard = false) {
    if (dirty && !discard) {
      setDialog({ kind: "close" });
      return;
    }
    try {
      await invoke("desktop_workbench_close");
    } catch (cause) {
      if (alive.current) setError(String(cause));
    }
  }
  useEffect(() => {
    if (!draft || dialog || busy) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      if (dirty) setDialog({ kind: "discard" });
      else void leave(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [draft, dirty, dialog, busy, leave]);
  function modify(fn: (layout: Layout) => Layout, destinationId = page?.id, sourceId = page?.id) {
    if (!editing) return direct.commit(layout, fn(layout), sourceId);
    setDraft(old => old && editDraft(old, fn, sourceId, destinationId));
    setError("");
  }
  function followHistory(direction: HistoryDirection) {
    const next = draft && stepDraft(draft, direction);
    if (!next) return;
    setDraft(next);
    if (next.pageId) selectPage(next.pageId);
    setNotice(direction === "undo" ? "已撤销上一步" : "已重做上一步");
  }
  function changePage(fn: (page: DesktopPage) => DesktopPage) {
    if (page) modify((value) => updatePage(value, page.id, fn));
  }
  function moveCardTo(card: Card, destinationId: string, sourceId = page?.id) {
    if (!sourceId || destinationId === sourceId) return;
    modify(value=>transferCard(value,sourceId,destinationId,card),destinationId,sourceId);
    selectPage(destinationId);
    setDialog(null);
    if (editing) setNotice("已移到这一页");
  }
  function dropOnPage(card: Card, destinationId: string, sourceId: string, gridId?: string) {
    if (gridId && card.resource_id) {
      const next = unpackToPage(layout, sourceId, gridId, card.resource_id, destinationId, columns, card);
      if (next) { modify(() => next, destinationId, sourceId); selectPage(destinationId); }
      else { selectPage(sourceId); setNotice("本页放不下这个图标"); }
      return;
    }
    const destination = layout.pages.find(item => item.id === destinationId);
    const next = destination && planPageTransfer(destination,card,columns);
    if (next) moveCardTo(next,destinationId,sourceId);
    else { selectPage(sourceId); setNotice("这一页没有足够的空位，请换一页。"); }
  }
  async function finish(next: Snapshot, message: string) {
    if (!alive.current || next.scope !== snapshot.scope) return;
    if (previewAppearance !== null) saveAppearance(previewAppearance);
    setPreviewAppearance(null);
    if (next.revision === snapshot.revision) accept(next);
    else acceptLayout(next);
    setDraft(null);
    setDialog(null);
    setNotice(message);
    if (layer.current) await leaveLayer();
  }
  async function save() {
    if (!draft) return;
    await action(async () => {
      const next = layoutChanged ? await saveLayout(snapshot.scope, draft.base, draft.layout) : snapshot;
      await finish(next, layoutChanged ? "布局已保存" : "组件外观已保存");
      if(layoutChanged)await clearRemovedScenes(snapshot.scope,draft.original,next.layout).catch(()=>setError("布局已保存，部分本地媒体副本未能清除。"));
    });
  }
  async function apply(scope: string, expected: number, value: Layout, revision?: number) {
    if (operation.current) throw new Error("请等待当前操作完成");
    operation.current = true;
    setBusy(true);
    try {
      const next = revision !== undefined ? await restoreLayout(scope, expected, revision) : await saveLayout(scope, expected, value);
      await finish(next, revision !== undefined ? "历史布局已恢复" : "模板已应用");
    } catch (cause) {
      if (isConflict(cause)) await refresh();
      throw cause;
    } finally {
      operation.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function openCard(card: Card) {
    if (card.kind === "approval" && !card.resource_id) {
      setDialog({ kind: "approvals" });
      void refresh();
      return;
    }
    if (!card.resource_id || card.kind === "clock") return;
    if (card.kind === "folder") {
      setDialog({kind:"folder",id:card.resource_id});
      return;
    }
    await openBoundTarget(card.kind, card.resource_id);
  }
  async function openBoundTarget(kind: Card["kind"], id: string) {
    await action(async () => {
      try {
        if (isShortcut(kind)) {
          await openDesktopShortcut(snapshot.scope,id);
          recordGameLaunch(snapshot.scope,layout,id);
        }
        else await openTarget(snapshot.scope, kind, id);
        if (alive.current) setDialog(null);
      } finally {
        if (alive.current) void refresh();
      }
    });
  }
  const offline = !!transportError;
  const folder = dialog?.kind === "folder" ? snapshot.catalog.folders?.find(item=>item.id===dialog.id) : undefined;
  function addCards(pageId: string, update: (page: DesktopPage) => DesktopPage) {
    modify(value => updatePage(value, pageId, update), pageId);
    setDialog(null);
  }
  function openMenu(point: Point, place = false) {
    document.dispatchEvent(new Event("desktop:close-style"));
    if (!busy && !dialog && !document.querySelector('[data-card-moving="true"]'))
      setMenu({ point, pageId: page?.id, at: place ? cellAt(point) : undefined });
  }
  function toggle() {
    if (busy || offline || dialog) return;
    closeMenu();
    if (editing) { if (conflict) return; void (dirty ? save() : leave()); }
    else void begin();
  }
  const liquid=style.material!=="frosted" && !snapshot.low_memory;
  const {wall,displayPage,theme,side,glass}=useDesktopDecor(snapshot,page,style,visible,editing,monitorId);
  const stage=useWindowsStage(visible,setError,style,liquid);
  function menuAction(item: MenuAction) {
    const target = menu?.pageId ? layout.pages.find(item => item.id === menu.pageId) : page;
    const at = menu?.at;
    closeMenu();
    if (item === "preferences") return setDialog({kind:"preferences"});
    if (item === "stage") return stage.open();
    if (item === "edit") return toggle();
    if (item === "home" || item === "software" || item === "organize") return showPanel(item === "organize" ? "icons" : item);
    if(item==="widgets")return showPanel("widgets");
    if(isWidget(item)){
      if(!target)return;
      try{
        const next=addWidget(target,item,columns,at,layout.pages);
        if(next===target)setNotice("当前布局已有这个组件");
        else modify(value=>updatePage(value,target.id,()=>next),target.id);
      }catch(e){setError(e instanceof Error?e.message:String(e));}
      return;
    }
    if (!editing) return;
    if (menu?.pageTools && target && item !== "new_page") selectPage(target.id);
    switch (item) {
      case "delete_page": setDialog({kind:"deletePage"}); break;
      case "new_page": setDialog({kind:"page",create:true}); break;
      case "page": setDialog({kind:"page",create:false}); break;
      case "group": setDialog({kind:"group"}); break;
      case "shortcuts":
        if (target) { loadShortcuts(); setDialog({kind:"shortcuts", pageId:target.id, at}); }
        break;
      case "history":
      case "templates": setDialog({kind:item}); break;
      default: {
        if (!target) return;
        const bottom = !at && item === "dock" ? cellAt({ x:innerWidth / 2, y:innerHeight - 36 }) : undefined;
        const card = createGridCard(target, item, columns, at, bottom);
        if (!card) { setError("这页放不下了，可以新建一页。"); return; }
        modify(value => updatePage(value, target.id, current => upsertCard(current, card)), target.id);
      }
    }
  }
  function showPanel(panel: "home" | "icons" | "software" | "widgets") {
    void action(() => invoke<void>("show_main_from_desktop_pet", panel === "home" ? { desktop:true } : { panel }));
  }
  const collect = gridCollector(layout, (next, id, source) => modify(() => next, id, source), setNotice, editing);
  const external = useDesktopShortcutDrop({ enabled: visible && !menu && !dialog && !busy && !offline, editing, systemPage:true,
    pages: turnPages, page, columns, select: selectPage, notice: setNotice,
    add: (id, cards, source) => modify(value => updatePage(value, id, p => ({ ...p, cards })), id, source), collect });
  const gesture = useWorkbenchGestures({
    onIconWheel: shortcutScale.zoom,
    onIconWheelError: setError,
    nativeDrag: external.nativeDrag,
    dismiss: () => {
      if (document.querySelector(".dw-menu-root[data-native-popup]")) return;
      document.dispatchEvent(new Event("desktop:close-style"));
      closeMenu();
      setDialog(old=>old?.kind==="cardSettings" || old?.kind==="icon" ? null : old);
    },
    menu: point => openMenu(point, true),
    toggle,
    page: delta => {
      if (dialog || menu || busy || turnPages.length < 2 || document.querySelector('[data-card-moving="true"]')) return;
      setSelected(previous=>{
        const start = Math.max(0,turnPages.findIndex(p=>p.id===previous));
        return turnPages[((start + delta) % turnPages.length + turnPages.length) % turnPages.length].id;
      });
      setNotice(""); setError("");
    },
  });
  const items=desktopItemEvents({pageId:page?.id,busy,editing,dialog:dialog?.kind,menu:!!menu,
    closeMenu,openMenu,setDialog,begin,loadShortcuts});
  return (<>
    <main
      className="dw-workbench"
      ref={glass}
      data-material={liquid?"liquid":"frosted"}
      data-density={page?.density ?? "comfortable"}
      style={appearanceStyle(style)}
      data-appearance={style.mode}
      data-scene={sceneForPage(page)?.id} data-side={side}
      data-backdrop={theme}
      data-icon-labels={style.labels}
      data-icon-tiles={style.tiles}
      data-motion={style.motion && !snapshot.low_memory}
      data-pressure={snapshot.low_memory}
      data-editing={editing}
      data-mode={editing ? "edit" : "simple"}
      data-desktop-private-page="false"
      data-managed-icons={surface.managed}
      data-blank-page={isBlankPage(page)&&!page?.cards.length&&!page?.groups.length}
      data-native-drop-enabled={external.canStart}
      data-icon-scale={shortcutScale.step}
      data-desktop-wheel-icons={visible && !busy && !dialog && !menu}
      data-desktop-wheel-pages={turnPages.length>1 && !busy && !dialog && !menu}
      {...gesture}
      {...items.bindings}
    >
      {external.overlay}
      <DesktopModeHint editing={editing} page={page} pages={turnPages} notice={notice} />
      {draft && <WorkbenchEditBar canUndo={draft.past.length>0} canRedo={draft.future.length>0}
        backgroundPage={page?.id}
        busy={busy} overlayOpen={!!dialog || !!menu} saveDisabled={conflict || offline}
        appearance={style} onAppearance={setPreviewAppearance}
        onAdd={point => page ? setMenu({point,pageId:page.id,create:true}) : setDialog({ kind: "page", create: true })}
        onStep={followHistory} onCancel={cancel} onDone={toggle}/>}
      {menu && <WorkbenchMenu key={[menu.point.x,menu.point.y,menu.pageId,menu.pageTools,menu.create].join(":")} point={menu.point}
        onPreset={choice=>void action(async()=>selectPage(await chooseArrangement(snapshot,turnPages,choice,monitorId,accept)))}
        pageId={menu.pageId} pages={editing ? pages : turnPages} onSelect={selectPage} pageTools={menu.pageTools}
        editing={editing} busy={busy || offline} pageName={layout.pages.find(item => item.id === menu.pageId)?.name}
        onClose={closeMenu} onAction={menuAction} onError={setError} startInCreate={menu.create}
        onMain={()=>{closeMenu();void action(()=>invoke<void>("show_main_from_desktop_pet"));}}
        onPeek={()=>{closeMenu();void action(()=>invoke<void>("desktop_workbench_peek"));}}
        onExit={()=>{closeMenu();void closeWindow();}}/>}
      {(error || transportError) && (
        <div role="alert" className="dw-alert" data-desktop-region="">
          {error || transportError}
          {transportError && <button onClick={() => void refresh()}>重试</button>}
        </div>
      )}
      {conflict && (
        <div className="dw-alert" role="alert" data-desktop-region="">
          其他窗口已保存新版本。
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft(createDraft(snapshot.revision, screenLayout));
              setNotice("已载入最新布局");
              setError("");
            }}
          >
            <RotateCcw size={13} />
            舍弃草稿并载入
          </button>
        </div>
      )}
      <IconTheme.Provider value={style}>
      <SceneDateProvider key={page?.id} page={page} plan={snapshot.agenda} editing={editing} home={()=>selectPage(monitorPages[0].id)} notice={setNotice}>
      <WorkbenchPageView
        page={displayPage}
        gap={style.gap}
        wall={wall} motion={style.motion}
        edgePages={turnPages}
        onSelect={selectPage}
        systemIcons
        snapshot={snapshot}
        editing={editing}
        visible={visible}
        busy={busy}
        offline={offline}
        columns={columns}
        onColumns={setColumns}
        onMove={updated=>modify(current=>updatePage(current,updated.id,()=>updated))}
        onPageDrop={dropOnPage}
        onCollect={collect}
        onPageHover={setPageDropTarget}
        onConfigure={items.configure}
        onGroup={(group) => setDialog({ kind: "group", group })}
        onOpen={openCard}
        onNotice={setNotice}
      />
      </SceneDateProvider>
      </IconTheme.Provider>
      {notice && editing && <div className="dw-status" data-desktop-region=""><span role="status">{notice}</span></div>}
      {dialog?.kind==="preferences" && surface.settings(()=>setDialog(null),editing)}
      {dialog?.kind==="icon" && contextCard && <DesktopIconMenu card={contextCard} slot={dialog.slot}
        style={style} snapshot={snapshot} point={dialog.point} onClose={()=>setDialog(null)}
        perform={action} onOpen={openCard} onEdit={()=>items.editIcon(dialog.id,dialog.slot)}
        onRemove={()=>{
          setDialog(null);
          const next=removeIcon(layout,dialog.pageId,dialog.id,dialog.slot);
          if(editing) modify(()=>next);
          else direct.commit(layout,next,dialog.pageId,true);
        }}/>}
      {dialog?.kind==="iconEditor" && contextCard && sourcePage && <DesktopIconEditor
        card={contextCard} slot={dialog.slot} page={sourcePage} layout={layout} columns={columns} from={dialog.from}
        style={style} snapshot={snapshot} busy={busy} onClose={()=>setDialog(null)}
        onApply={(nextStyle,next,id)=>{
          setPreviewAppearance(nextStyle);
          if(next!==layout){modify(()=>next,id,sourcePage.id);selectPage(id);}
          setDialog(null);
        }}
        onLayout={()=>{
          loadShortcuts();
          setDialog(dialog.slot ? {kind:"gridContents",id:dialog.id,pageId:dialog.pageId}
            : {kind:"card",card:contextCard,pageId:dialog.pageId});
        }}/>}
      {direct.undo && !editing && !dialog && !menu && !notice && <div className="dw-status dw-removed" role="status" data-desktop-region="">
        已移除图标<button type="button" disabled={busy} onClick={direct.undo}>撤销</button>
      </div>}
      {dialog?.kind==="cardSettings" && sourcePage && contextCard && <WorkbenchCardSettings page={sourcePage}
        card={contextCard} columns={columns} point={dialog.point} onClose={()=>setDialog(null)}
        onUpdate={next=>modify(value=>updatePage(value,sourcePage.id,()=>next))}
        onRemove={()=>addCards(sourcePage.id,p=>({...p,cards:p.cards.filter(c=>c.id!==contextCard.id)}))}
        onContents={()=>{if(contextCard.kind==="grid"){loadShortcuts();setDialog({...dialog,kind:"gridContents"});}
          else setDialog({kind:"card",card:contextCard,pageId:sourcePage.id});}}/>}
      {dialog?.kind==="gridContents" && sourcePage && contextCard && <GridContents card={contextCard} snapshot={snapshot}
        error={shortcutError} onReload={loadShortcuts} onClose={()=>setDialog(null)}
        onSave={shortcuts=>addCards(sourcePage.id,p=>upsertCard(p,selectGridIcons(contextCard,shortcuts)))}/>}
      {dialog?.kind === "card" && sourcePage && (
        <WorkbenchCardDialog
          page={sourcePage}
          pages={layout.pages}
          existing={dialog.card}
          initialKind={dialog.initialKind} pending={busy} saveError={error}
          at={dialog.at}
          snapshot={snapshot}
          columns={columns}
          onClose={() => setDialog(null)}
          onSave={(card, destinationId) => {
            if (destinationId === sourcePage.id) {
              addCards(sourcePage.id, p=>upsertCard(p,card));
              return;
            }
            moveCardTo(card,destinationId);
          }}
          onRemove={(id) => {
            changePage((p) => ({ ...p, cards: p.cards.filter((c) => c.id !== id) }));
            setDialog(null);
          }}
        />
      )}
      {editing && <DesktopPageRail overlayOpen={!!menu || !!dialog} pages={pages} selected={page?.id} dropTarget={pageDropTarget} onSelect={selectPage}
        onAdd={()=>setDialog({kind:"page",create:true})} addDisabled={busy || offline}
        onPageMenu={(pageId, point) => setMenu({point, pageId, pageTools:true})} onMenu={openMenu}
        onOrganize={() => showPanel("icons")} onHome={() => showPanel("home")} />}
      {dialog?.kind === "shortcuts" && sourcePage && <WorkbenchShortcutPicker scope={snapshot.scope} page={sourcePage} columns={columns} at={dialog.at} pending={busy} saveError={error}
        entries={snapshot.catalog.shortcuts} error={shortcutError} onReload={loadShortcuts} onClose={() => setDialog(null)}
        onSave={cards => addCards(sourcePage.id, current=>({ ...current,cards }))} />}
      {dialog?.kind === "page" && (
        <WorkbenchPageDialog
          pending={busy} saveError={error}
          existing={dialog.create ? undefined : page}
          snapshot={snapshot}
          monitors={monitors}
          canRemove={layout.pages.length > 1}
          onClose={() => setDialog(null)}
          onRemove={() => setDialog({ kind: "deletePage" })}
          onSave={(p) => {
            modify((value) => ({
              ...value,
              pages: dialog.create ? [...value.pages, p] : value.pages.map((old) => (old.id === p.id ? p : old)),
            }), p.id);
            selectPage(p.id);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "group" && page && (
        <WorkbenchGroupDialog
          existing={dialog.group}
          hasCards={!!dialog.group && page.cards.some((c) => c.group_id === dialog.group?.id)}
          onClose={() => setDialog(null)}
          onSave={(group) => {
            changePage((p) => ({
              ...p,
              groups: dialog.group ? p.groups.map((old) => (old.id === group.id ? group : old)) : [...p.groups, group],
            }));
            setDialog(null);
          }}
          onRemove={() => {
            changePage((p) => ({ ...p, groups: p.groups.filter((g) => g.id !== dialog.group?.id) }));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "deletePage" && page && (
        <ConfirmDialog
          open
          title="移除页面"
          description={removalNote(page)}
          confirmLabel="移除"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            modify((value) => ({ ...value, pages: value.pages.filter((p) => p.id !== page.id) }));
            setDialog(null);
          }}
        />
      )}
      {(dialog?.kind === "discard" || dialog?.kind === "close") && (
        <DiscardLayoutDialog close={dialog.kind === "close"} onCancel={() => setDialog(null)}
          onDiscard={async close => { await leave(true); if (close) await closeWindow(true); }}/>
      )}
      {(dialog?.kind === "history" || dialog?.kind === "templates") && (
        <WorkbenchLibraryDialog
          mode={dialog.kind}
          snapshot={snapshot}
          draft={layout}
          dirty={dirty}
          onApply={apply}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "folder" && (
        <Modal open layout="viewer" title={folder?.title ?? "收纳格"} onClose={() => setDialog(null)}>
          {folder ? <FolderEntries key={folder.id} folder={folder} onChanged={()=>void refresh()}/> : <p>该格子已移除。</p>}
        </Modal>
      )}
      {dialog?.kind === "approvals" && <ApprovalList snapshot={snapshot} disabled={busy || offline}
        onClose={() => setDialog(null)} onOpen={id => void openBoundTarget("approval", id)} error={error}/>}
    </main>
  </>);
}
