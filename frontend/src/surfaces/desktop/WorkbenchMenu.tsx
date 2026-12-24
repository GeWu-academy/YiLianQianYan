import LayoutMenuItems from "./LayoutMenuItems";
import type {Arrangement} from "./sceneLayout";
import {widgetChoices,widgetNames,type WidgetKind} from "./deskWidgets";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  PanelsTopLeft,AppWindow, PanelsLeftBottom, BookOpen, Check, CheckCheck, ChevronDown, ChevronRight, ChevronUp, FolderClosed, FolderPlus,
  History, House, Layers, LayoutGrid, MessageCircle, Monitor, Pencil, Plus, Settings2, SlidersHorizontal, SquarePlus, Trash2,
} from "lucide-react";
import WorkbenchShellMenu, { useShellMenu } from "./WorkbenchShellMenu";
import type { DesktopPage } from "./desktopWorkbenchApi";
import WorkbenchWindowActions from "./WorkbenchWindowActions";
import "./workbenchMenu.css";

export type MenuAction = WidgetKind | "widgets" | "dock" | "grid_small" | "grid_medium" | "grid_large" | "clock" | "agenda" | "approval" | "workspace" | "conversation" | "folder" | "shortcuts"
  | "new_page" | "page" | "delete_page" | "group" | "history" | "templates" | "edit" | "home" | "organize" | "software" | "preferences" | "stage";
export type Point = { x: number; y: number };

const branches = [
  { id: "pages", label: "切换布局", Icon: Layers },
  { id: "create", label: "添加组件", Icon: SquarePlus },
  { id: "system", label: "Windows 桌面", Icon: Monitor },
  { id: "manage", label: "桌面管理", Icon: Settings2 },
] as const;
type Branch = (typeof branches)[number]["id"];

const components = [
  { id: "shortcuts", label: "快捷方式", Icon: AppWindow },
  { id: "folder", label: "收纳格", Icon: FolderClosed },
  { id: "conversation", label: "继续对话", Icon: MessageCircle },
  { id: "workspace", label: "空间", Icon: LayoutGrid },
  { id: "approval", label: "待确认任务", Icon: CheckCheck },
] as const;

type Props = {
  point: Point;
  pageName?: string;
  pageId?: string;
  pages: DesktopPage[];
  pageTools?: boolean;
  onSelect: (id: string) => void;
  onPreset?:(choice:Arrangement)=>void;
  editing: boolean;
  busy: boolean;
  onAction: (action: MenuAction) => void;
  onClose: () => void;
  onMain: () => void;
  onPeek: () => void;
  onExit: () => void;
  onError: (message: string) => void;
  startInCreate?: boolean;
};

function clamp(value: number, extent: number, viewport: number) {
  return Math.max(6, Math.min(value, viewport - extent - 6));
}

function besidePointer(anchor: number, extent: number, viewport: number) {
  return clamp(anchor + extent + 10 <= viewport ? anchor + 4 : anchor - extent - 4, extent, viewport);
}

function navigateRows(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'))
    .filter(button => button.offsetHeight > 0);
  if (!buttons.length) return;
  event.preventDefault();
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
  return buttons[next];
}

// A long list gets one scrollable viewport. Its controls take space only on
// shorter screens, while keyboard navigation continues to focus the command.
function MenuChoices({children}:{children:ReactNode}) {
  const list = useRef<HTMLDivElement>(null);
  const [steps,setSteps] = useState({up:false,down:false});
  useLayoutEffect(() => {
    const viewport = list.current!;
    const content = viewport.firstElementChild!;
    function update() {
      const room = viewport.clientHeight + Array.from(viewport.parentElement!.querySelectorAll<HTMLElement>(".dw-menu-step"))
        .reduce((sum,button) => sum + button.offsetHeight,0);
      const long = viewport.scrollHeight > room + 1;
      const up = long && viewport.scrollTop > .5;
      const down = long && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - .5;
      setSteps(last => up === last.up && down === last.down ? last : {up,down});
    }
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(content);
    viewport.addEventListener("scroll",update);
    update();
    return () => { observer.disconnect(); viewport.removeEventListener("scroll",update); };
  },[]);
  const step = (up:boolean) => {
    const Arrow = up ? ChevronUp : ChevronDown;
    return <button type="button" className="dw-menu-step" tabIndex={-1} disabled={up ? !steps.up : !steps.down}
      aria-label={up ? "向上查看更多命令" : "向下查看更多命令"} onClick={()=>{
        const viewport = list.current!;
        viewport.parentElement?.focus({preventScroll:true});
        viewport.scrollBy(0, (up ? -1 : 1) * Math.max(26,viewport.clientHeight-26));
      }}><Arrow size={14} aria-hidden="true"/></button>;
  };
  const long = steps.up || steps.down;
  return <>
    {long && step(true)}
    <div className="dw-menu-list" ref={list}><div>{children}</div></div>
    {long && step(false)}
  </>;
}

export default function WorkbenchMenu({ onPreset, point, pageName, pageId, pages, pageTools, onSelect, editing, busy, onAction, onClose, onMain, onPeek, onExit, onError, startInCreate }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const child = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  const timer = useRef<number>();
  const focusChild = useRef(!!startInCreate);
  const focusParent = useRef<Branch | null>(null);
  const [branch, setBranch] = useState<Branch | null>(startInCreate ? "create" : null);
  const nativePopup = useRef(false);
  const childId = useId();
  const hasShell = !!window.__TAURI_INTERNALS__ && navigator.userAgent.includes("Windows");
  const [prepareShell, setPrepareShell] = useState(!startInCreate && !pageTools);
  const shell = useShellMenu(hasShell && prepareShell ? point : undefined);
  const label = branches.find(item => item.id === branch)?.label;
  const trigger = (id: Branch) => root.current?.querySelector<HTMLButtonElement>(`[data-branch="${id}"]`);
  const firstChild = () => child.current?.querySelector('[role="status"]')
    ? child.current : child.current?.querySelector<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)');
  const clearHover = useCallback(() => window.clearTimeout(timer.current), []);
  const setNativePopup = useCallback((active:boolean) => {
    clearHover();
    nativePopup.current = active;
    root.current?.toggleAttribute("data-native-popup", active);
  },[clearHover]);

  const position = useCallback(() => {
    const main = root.current;
    if (!main) return;
    let x = besidePointer(point.x, main.offsetWidth, innerWidth);
    let y = besidePointer(point.y, main.offsetHeight, innerHeight);
    const flyout = child.current;
    const width = flyout?.offsetWidth ?? 0;
    const sideBySide = innerWidth >= main.offsetWidth + width + 14;
    if (flyout && width) {
      if (sideBySide) {
        flyout.style.maxHeight = "";
        const right = innerWidth - main.offsetWidth - width - 8;
        const left = width + 8;
        if (x > right && x < left) x = x-right < left-x ? right : left;
      } else {
        flyout.style.maxHeight = Math.max(0,innerHeight-main.offsetHeight-14)+"px";
        const total = main.offsetHeight + flyout.offsetHeight + 2;
        y = clamp(y,total,innerHeight);
      }
    }
    main.style.left = x + "px";
    main.style.top = y + "px";
    if (!flyout || !branch) return;
    const button = trigger(branch);
    const right = x + main.offsetWidth + 2;
    const left = x - width - 2;
    const anchor = button ? button.getBoundingClientRect().top-4 : y;
    flyout.style.left = (sideBySide ? right+width <= innerWidth-6 ? right : left : clamp(x,width,innerWidth))+"px";
    flyout.style.top = (sideBySide ? clamp(anchor,flyout.offsetHeight,innerHeight) : y+main.offsetHeight+2)+"px";
  }, [point, branch]);

  useLayoutEffect(() => {
    position();
    const observer = new ResizeObserver(position);
    observer.observe(root.current!);
    if (child.current) observer.observe(child.current);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, [position]);

  useLayoutEffect(() => {
    if (branch) {
      if (focusChild.current) {
        if (!child.current?.contains(document.activeElement)) (firstChild() ?? child.current)?.focus({ preventScroll: true });
      }
      focusChild.current = false;
    } else {
      const button = focusParent.current ? trigger(focusParent.current) : root.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      button?.focus({ preventScroll: true });
      focusParent.current = null;
    }
  }, [branch]);

  const back = useCallback(() => {
    clearHover();
    focusParent.current = branch;
    setBranch(null);
  }, [branch, clearHover]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (nativePopup.current) return;
      if (event.button !== 2 && !root.current?.contains(event.target as Node) && !child.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (nativePopup.current) return;
      if (event.key !== "Escape" && event.key !== "Tab") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape" && branch) { back(); return; }
      onClose();
      const previous = opener.current;
      const target = previous instanceof HTMLElement && previous !== document.body && previous.isConnected ? previous
        : document.querySelector<HTMLElement>('.dw-page-rail [aria-current="page"]') ?? document.querySelector<HTMLElement>(".dw-scroll");
      target?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    const blur = () => { if (!nativePopup.current) onClose(); };
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", key, true);
      clearHover();
    };
  }, [branch, back, clearHover, onClose]);

  function open(id: Branch, focus: boolean) {
    clearHover();
    if (nativePopup.current) return;
    if (id === "system") setPrepareShell(true);
    if (branch === id) {
      if (focus) firstChild()?.focus({ preventScroll: true });
      return;
    }
    focusChild.current = focus;
    if (!focus) trigger(id)?.focus({ preventScroll: true });
    setBranch(id);
  }

  const item = (id: MenuAction, text: string, Icon: typeof Plus, disabled = false) => (
    <button key={id} type="button" role="menuitem" className="dw-menu-item" disabled={busy || disabled} onClick={() => onAction(id)}>
      <Icon size={15} aria-hidden="true"/><span className="dw-menu-item-label">{text}</span>
    </button>
  );

  const switchLabel = editing ? "精简模式" : "编辑模式";
  const ModeIcon = editing ? Check : Pencil;
  const visibleBranches = branches.filter(({id}) => {
    if (id === "create") return !!pageName;
    if (id === "pages") return !editing && (!!onPreset || pages.length > 1);
    if (id === "system") return hasShell;
    return true;
  });
  return <>
    <div ref={root} className="dw-context dw-menu-root" role="menu" aria-label={pageTools ? "页面操作" : "桌面操作"}
      data-desktop-region="" onContextMenu={event => event.preventDefault()}
      onPointerLeave={clearHover} onKeyDown={event => {
        clearHover();
        const id = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-branch]")?.dataset.branch as Branch | undefined;
        if (event.key === "ArrowRight" && id) { event.preventDefault(); open(id, true); }
        else {
          const next = navigateRows(event);
          if (branch && next) {
            focusParent.current = next.dataset.branch as Branch;
            setBranch(null);
          }
        }
      }}>
      {pageName && <div className="dw-menu-page" title={pageName}><Layers size={12} aria-hidden="true"/><span>{pageName}</span></div>}
      {pageTools ? <>
        {item("new_page", "新建布局", Plus)}
        {item("page", "布局设置", Settings2)}
        {item("delete_page", "移除布局", Trash2, pages.length <= 1)}
      </> : <>
      <button type="button" role="menuitem" className="dw-menu-item dw-mode-switch" disabled={busy}
        aria-label={switchLabel} aria-description={editing ? "保存调整并退出编辑，也可单击鼠标中键" : "编辑图标和组件，也可单击鼠标中键"}
        onPointerEnter={() => { clearHover(); if (branch && !nativePopup.current) back(); }}
        onClick={() => onAction("edit")}>
        <ModeIcon size={16} aria-hidden="true"/>{switchLabel}<span aria-hidden="true">{editing ? "保存并返回" : "鼠标中键"}</span>
      </button>
      {!editing && item("stage", "台前调度", PanelsLeftBottom)}
      {visibleBranches.map(({ id, label: name, Icon }) => (
        <button key={id} type="button" role="menuitem" className="dw-menu-item" data-branch={id} disabled={id === "create" && (busy || !pageName)}
          aria-haspopup="menu" aria-expanded={branch === id} aria-controls={branch === id ? childId : undefined}
          onPointerLeave={clearHover}
          onPointerEnter={event => {
            clearHover();
            if (event.pointerType === "mouse" && branch !== id && !event.currentTarget.disabled) {
              if (id === "system") setPrepareShell(true);
              // First flyout is fast. Leave a little more time when crossing a
              // sibling on the way to the panel that's already open.
              timer.current = window.setTimeout(() => open(id, false), branch ? 90 : 50);
            }
          }}
          onClick={() => open(id, true)}>
          <Icon size={16} aria-hidden="true"/><span className="dw-menu-item-label">{name}</span><ChevronRight className="dw-menu-next" size={14} aria-hidden="true"/>
        </button>
      ))}
      </>}
    </div>
    {branch && <div key={branch} ref={child} id={childId} className="dw-context dw-menu-child" role="menu"
      aria-label={label} data-desktop-region="" tabIndex={-1}
      onPointerEnter={clearHover} onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === "ArrowLeft") { event.preventDefault(); back(); }
        else navigateRows(event);
      }}>
      <MenuChoices>
      {branch === "create" && <>
        {widgetChoices.map(([id,Icon])=>item(id,widgetNames[id],Icon,!pageName))}
        {item("calendarAgenda",widgetNames.calendarAgenda,PanelsTopLeft,!pageName)}
        {editing&&<><hr role="separator"/>
        <div className="dw-preset-row" role="group" aria-label="新建格子">
          {(["grid_small", "grid_medium", "grid_large"] as const).map((id, i) => {
            const name = ["小型格子", "中型格子", "大型格子"][i];
            return <button key={id} type="button" role="menuitem" disabled={busy || !pageName}
              aria-label={name} title={name + " · " + (i + 2) + " × " + (i + 2)} onClick={() => onAction(id)}>
              <span className="dw-preset-icon" style={{backgroundSize: 100 / (i + 2) + "% " + 100 / (i + 2) + "%"}}/>{name}
            </button>;
          })}
        </div>
        {item("dock", "快捷栏", Layers, !pageName)}
        <hr role="separator"/>
        {components.filter(entry => entry.id !== "shortcuts" || navigator.userAgent.includes("Windows"))
          .map(({ id, label: name, Icon }) => item(id, name, Icon, !pageName))}
        </>}
      </>}
      {branch === "system" && <WorkbenchShellMenu point={point} shell={shell} onClose={onClose} onError={onError} onLayout={position} onPopup={setNativePopup}/>}
      {branch === "pages" && <LayoutMenuItems pageId={pageId} pages={pages}
        select={id=>{onClose();onSelect(id);}} choose={onPreset?choice=>{onClose();onPreset(choice);}:undefined}
        settings={()=>onAction("widgets")}/>}
      {branch === "manage" && <>
        {editing ? <>
          {item("new_page", "新建布局", Plus)}
          {item("page", "布局设置", Settings2, !pageName)}
          {item("group", "新建分组", FolderPlus, !pageName)}
          <hr role="separator"/>
          {item("history", "布局历史", History)}
          {item("templates", "本地模板", BookOpen)}
        </> : <>
          {item("home", "管理台", House)}
          {item("software", "软件挂载", AppWindow)}
          {item("organize", "整理桌面图标", LayoutGrid)}
        </>}
        {item("preferences", "桌面偏好", SlidersHorizontal)}
        <div className="dw-menu-window" role="group" aria-label="窗口操作">
          <WorkbenchWindowActions busy={busy} editing={editing} onMain={onMain} onPeek={onPeek} onClose={onExit}/>
        </div>
      </>}
      </MenuChoices>
    </div>}
  </>;
}
