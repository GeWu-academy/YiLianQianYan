import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { useFloatingDrag } from "../../features/voice/floatingSurface";
import { useDesktopPetChatActivity, type TaskNotice } from "./desktopPetChat";
import { useDesktopPetMotion } from "./useDesktopPetMotion";
import type { PetCanvasControl } from "./Live2DPetCanvas";
import { loadPetModel, type PetModelPackage } from "./petModel";
import { PET_ACTIVITY_LABELS, PET_MODEL_CHANGE, PET_PREFERENCES, readPetPreferences } from "./petPreferences";
import {usePetIllustration} from "./usePetIllustration";
import {usePetShape} from "./usePetShape";
import PetArtwork from "./PetArtwork";
import "./desktopPet.css";

const Live2DPetCanvas = lazy(() => import("./Live2DPetCanvas"));

export default function DesktopPet() {
  const [error, setError] = useState("");
  const [companion, setCompanion] = useState<{display_name: string; avatar: string | null}>({display_name: "小涟", avatar: null});
  const [preferences, setPreferences] = useState(readPetPreferences);
  const [lowMemory, setLowMemory] = useState(false);
  const surface=useRef<HTMLElement>(null);
  usePetShape(surface,setError);
  const illustration=usePetIllustration();
  const source=preferences.source??"automatic";
  const artwork=source==="illustration"?illustration.src:source==="automatic"?companion.avatar:null;
  const pose=preferences.pose??"full";
  const portrait=source==="illustration"&&!!artwork&&pose==="full";
  const [reveal,setReveal]=useState(false);
  const closeTimer=useRef(0);
  useEffect(()=>()=>clearTimeout(closeTimer.current),[]);
  const renderPreferences=useMemo(()=>lowMemory ? {...preferences,reducedMotion:true} : preferences,[preferences,lowMemory]);
  const [modelPackage, setModelPackage] = useState<PetModelPackage | null>(null);
  const [live2DReady, setLive2DReady] = useState(false);
  const [modelError, setModelError] = useState("");
  const [taskNotice, setTaskNotice] = useState<TaskNotice | null>(null);
  const canvas = useRef<PetCanvasControl | null>(null);
  const motion = useDesktopPetMotion(!artwork || Boolean(modelPackage), renderPreferences.reducedMotion);
  const onTask = useCallback((notice:TaskNotice)=>{
    if(notice.reminder&&preferences.fullscreenReminders&&preferences.hideOnFullscreen&&navigator.userAgent.includes("Windows")){
      void import("@tauri-apps/api/core").then(({invoke})=>invoke<boolean>("desktop_pet_reminder")).then(peeking=>{
        if(peeking||!notice.fullscreenOnly)setTaskNotice(notice);
      }).catch(()=>{if(!notice.fullscreenOnly)setTaskNotice(notice);});
    }else if(!notice.fullscreenOnly)setTaskNotice(notice);
  },[preferences.fullscreenReminders,preferences.hideOnFullscreen]);
  useDesktopPetChatActivity(motion.onChatActivity, onTask,setLowMemory);
  useEffect(() => {
    if (!taskNotice) return;
    const timer = window.setTimeout(() => setTaskNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [taskNotice]);
  const drag = useFloatingDrag(() => {
    motion.startled();
    void showMain();
  }, () => setError("无法拖动，请重试。"), "double-click", {
    onTap: () => { canvas.current?.tap(); motion.tap(); },
    onDragStart: motion.lifted,
    canDrag: () => !preferences.locked,
  });

  useEffect(() => {
    let active = true;
    let request = 0;
    function reloadModel() {
      const id = ++request;
      if(source==="illustration"||source==="builtin"){
        setModelPackage(null);setModelError("");setLive2DReady(false);return;
      }
      void loadPetModel().then(next => {
        if (!active || id !== request) return;
        setLive2DReady(false);
        setModelError("");
        setModelPackage(next);
      }).catch(() => { if (active) setModelError("无法读取 Live2D 模型。"); });
    }
    function refresh(event: StorageEvent) {
      if (event.key === PET_MODEL_CHANGE) reloadModel();
      if (event.key === PET_PREFERENCES) setPreferences(readPetPreferences());
    }
    reloadModel();
    window.addEventListener("storage", refresh);
    return () => { active = false; window.removeEventListener("storage", refresh); };
  }, [source]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("desktop_pet_resize", { scale: preferences.scale,portrait }))
      .catch(() => setError("无法调整桌宠大小。"));
  }, [preferences.scale,portrait]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !navigator.userAgent.includes("Windows")) return;
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("desktop_pet_fullscreen_policy", { enabled: preferences.hideOnFullscreen }))
      .catch(() => setError("无法更新桌宠全屏设置。"));
  }, [preferences.hideOnFullscreen]);

  useEffect(() => {
    let active = true;
    let request = 0;
    async function refreshCompanion() {
      const current = ++request;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const display = await invoke<{display_name: string; avatar: string | null}>("desktop_pet_companion_display");
        if (active && current === request) setCompanion(display);
      } catch {
        // The local profile can be unavailable while the backend initializes.
      }
    }
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webviewWindow")
      .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().listen("companion:profile-changed", () => void refreshCompanion()))
      .then(dispose => { if (active) unlisten = dispose; else dispose(); })
      .catch(() => undefined)
      .finally(() => { if (active) void refreshCompanion(); });
    window.addEventListener("focus", refreshCompanion);
    return () => { active = false; unlisten?.(); window.removeEventListener("focus", refreshCompanion); };
  }, []);

  async function showMain() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("show_main_from_desktop_pet");
      setError("");
    } catch {
      setError("无法打开主窗口，请重试。");
    }
  }

  async function close() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      setError("无法关闭，请重试。");
    }
  }

  async function openMenu() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("show_desktop_pet_menu");
      setError("");
    } catch {
      setError("无法打开菜单，请重试。");
    }
  }

  const activity = taskNotice?.label ?? PET_ACTIVITY_LABELS[motion.clip as keyof typeof PET_ACTIVITY_LABELS];
  return (
    <main ref={surface} className="desktop-pet" data-motion={!renderPreferences.reducedMotion} data-reveal={reveal}
      onPointerEnter={()=>{clearTimeout(closeTimer.current);setReveal(true);}}
      onPointerLeave={()=>{
        clearTimeout(closeTimer.current);closeTimer.current=window.setTimeout(()=>setReveal(false),800);
        surface.current?.style.removeProperty("--pet-dx");surface.current?.style.removeProperty("--pet-dy");
      }}
      aria-label={`${companion.display_name}桌宠`} onContextMenu={event => {
      event.preventDefault();
      void openMenu();
    }} onKeyDown={event => {
      if (event.key === "Escape") void close();
    }}>
      <button
        className="desktop-pet-character"
        type="button"
        aria-label={`双击${companion.display_name}打开主窗口${preferences.locked ? "，位置已锁定" : "，按住拖动"}`}
        title={`${companion.display_name} · 双击打开主窗口`}
        data-position-locked={preferences.locked}
        onPointerEnter={event => { if (event.pointerType === "mouse") motion.enter(); }}
        onPointerLeave={event => { if (event.pointerType === "mouse") motion.leave(); }}
        {...drag}
        onPointerMove={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          if(event.pointerType==="mouse"&&!event.buttons&&!renderPreferences.reducedMotion){
            surface.current?.style.setProperty("--pet-dx",((event.clientX-bounds.left)/bounds.width-.5)*6+"px");
            surface.current?.style.setProperty("--pet-dy",((event.clientY-bounds.top)/bounds.height-.5)*4+"px");
          }
          canvas.current?.point(event.clientX - bounds.left, event.clientY - bounds.top);
          drag.onPointerMove(event);
        }}
      >
        {!live2DReady && <PetArtwork key={artwork||motion.sequence}
          src={artwork??motion.src} clip={artwork?undefined:motion.clip}
          pose={pose} onLoad={artwork?undefined:motion.loaded}
          onError={()=>setError("桌宠图片无法加载")}/>}
        {modelPackage && !modelError && <Suspense fallback={null}>
          <Live2DPetCanvas key={pose} modelPackage={modelPackage} preferences={renderPreferences}
            clip={motion.clip} sequence={motion.sequence} onReady={() => setLive2DReady(true)}
            onLoadClip={motion.loaded} onControl={control => { canvas.current = control; }}
            onFailure={message => { setLive2DReady(false); setModelError(message); }} />
        </Suspense>}
      </button>
      <button className="desktop-pet-close" type="button" aria-label="关闭桌宠" title="关闭桌宠" onClick={() => void close()}>
        <X size={14} aria-hidden="true" />
      </button>
      {activity && !error && !modelError && (taskNotice?.open
        ? <button type="button" aria-label={taskNotice.reminder?taskNotice.label+"，点击查看":"有新进展，打开主动对话"} className="desktop-pet-bubble pet-progress" onClick={()=>{
            taskNotice.open?.();
            setTaskNotice(null);
          }}>{activity}</button>
        : <p role="status" className="desktop-pet-bubble">{activity}</p>)}
      {(error || modelError || illustration.error) && <p role="alert" title={error || modelError || illustration.error} className="desktop-pet-error">{error || illustration.error || "Live2D 无法加载"}</p>}
    </main>
  );
}
