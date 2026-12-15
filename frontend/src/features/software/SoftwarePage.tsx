import ReadingReview from "./ReadingReview";
import type {ChatReading} from "../../api/software";
import {showToast} from "../../components/ui/CyreneToast";
import {chooseRoute,quickDestination,type LaunchRoute} from "./desktopMove";
import type {Program} from "./ProgramPicker";
import SoftwareSupervision from "./SoftwareSupervision";
import {useCallback, useEffect, useRef, useState} from "react";
import {Plus, RefreshCw, PanelLeft, ShieldCheck} from "lucide-react";
import {useLocation, useNavigate, useParams} from "react-router-dom";
import DesktopPageTabs from "../../surfaces/desktop/DesktopPageTabs";
import {setWorkbenchOpen} from "../../surfaces/desktop/desktopWorkbenchApi";
import SoftwareDesktopDialog from "./SoftwareDesktopDialog";
import WechatExcerptDialog from "./WechatExcerptDialog";
import {chatExcerptDraft} from "./chatExcerpt";
import SoftwareMountShell from "./SoftwareMountShell";
import {Button, EmptyState, ErrorState, Skeleton} from "../../components/ui";
import {listWorkspaces, type Workspace} from "../../api/workspaces";
import {
 closeWechatWindow, acknowledgeSoftware, acknowledgeSoftwareLaunch, attachSoftware, deleteSoftware, discoverSoftware, launchSoftware, listSoftware,
 getSoftwareDesktops, moveSoftwareDesktop, pinSoftwarePreview, visitSoftwareDesktop,
 readWechatConversation, readWechatFrame, presentSoftware, releaseSoftware, resumeSoftware, saveSoftware, setSoftwareMonitor, SoftwareApiError, stopSoftware, isSoftwareSession, initializeSoftwareHost,
 type SoftwareCandidate, type SoftwareSession, type SoftwareSnapshot, type SoftwareRegistration,
} from "../../api/software";
import SoftwareRegistrationDialog from "./SoftwareRegistrationDialog";
import SoftwareSessionPanel from "./SoftwareSessionPanel";
import {SoftwareArtwork} from "./SoftwareArtwork";
import {permissionRegistration} from "./softwareAccess";
import SoftwareLibrary from "./SoftwareLibrary";
import "./softwareStudio.css";
import SoftwareDialogs, {type SoftwareDialog} from "./SoftwareDialogs";
import {emptySoftwareDraft, softwareError, softwareRegistrationDraft, validateSoftwareDraft, type SoftwareDraft} from "./softwareForm";
import {
 softwareCanRemount, softwareHistory, softwarePageTarget, softwareSessionActive,
 softwareSessionEmbedded, softwareVisibleViewport, softwareWindowOwner, type SoftwareViewChoice,
} from "./softwarePolicy";

const blank: SoftwareSnapshot = {available: false, registrations: [], sessions: [], history: []};
// Only remember live session IDs in this client. A temporary detach before navigation
// must not overwrite a user's explicit choice to keep a window independent.
const viewChoices = new Map<string, SoftwareViewChoice>();
export default function SoftwarePage() {
 const {appId} = useParams();
 return <SoftwareWorkspace key={appId ?? "catalog"} desktopId={appId} />;
}
function SoftwareWorkspace({desktopId}: {desktopId?: string}) {
 const navigate = useNavigate();
 const {state, key: locationKey} = useLocation();
 const handledAccess = useRef<string>();
 const [accessNotice, setAccessNotice] = useState("");
 const target = desktopId ? softwarePageTarget(typeof state?.sessionId === "string" ? state.sessionId : "", viewChoices.get(desktopId)) : undefined;
 const reopen = useRef(target?.reopen);
 const [chatSource, setChatSource] = useState<{png:string}|{chat:ChatReading;sessionId:string;generation:number;revision:number}|null>(null);
 const [data, setData] = useState<SoftwareSnapshot>(blank), [loaded, setLoaded] = useState(false);
 const [loadError, setLoadError] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
 const [workspaces, setWorkspaces] = useState<Workspace[]>([]), [workspaceError, setWorkspaceError] = useState("");
 const [selectedId, setSelectedId] = useState(desktopId ?? ""), [sessionId, setSessionId] = useState(target?.sessionId ?? "");
 const [catalogOpen, setCatalogOpen] = useState<boolean>();
 const dialogTrigger = useRef<HTMLElement | null>(null);
 const [focusSession, setFocusSession] = useState("");
 const [refreshing,setRefreshing] = useState(false);
 const [query, setQuery] = useState(""), [workspaceFilter, setWorkspaceFilter] = useState("");
 const [dialog, setDialog] = useState<SoftwareDialog>(null), [draft, setDraft] = useState<SoftwareDraft>(emptySoftwareDraft);
 const [candidates, setCandidates] = useState<SoftwareCandidate[]>([]), [candidate, setCandidate] = useState("");
 const [reviewed, setReviewed] = useState(false), [uncertain, setUncertain] = useState<string | null>(null);
 const [launchOperationId, setLaunchOperationId] = useState("");
 const [approvedLaunch, setApprovedLaunch] = useState<SoftwareRegistration | null>(null);
 const [route,setRoute]=useState<LaunchRoute>("auto");
 const [desktopSession,setDesktopSession] = useState("");
 const [editingRegistration, setEditingRegistration] = useState<SoftwareRegistration | undefined>();
 const [removingRegistration, setRemovingRegistration] = useState<SoftwareRegistration | null>(null);
 const alive = useRef(true), flight = useRef(false), refreshSequence = useRef(0), presentation = useRef<Promise<unknown> | null>(null);
 const initialization = useRef<Promise<void> | null>(null), bindingReady = useRef(false);
 const dataRef = useRef(data), idRef = useRef(sessionId), viewport = useRef<HTMLDivElement>(null);
 dataRef.current = data; idRef.current = sessionId;
 const registration = data.registrations.find(item => item.id === selectedId);
 const sessions = data.sessions.filter(item => item.registration_id === selectedId);
 const session = sessions.find(item => item.id === sessionId);
 const evidence = data.capability_evidence?.find(record => record.registration_id === registration?.id && record.session_id === (session?.id ?? null) && record.generation === (session?.generation ?? null));
 const canFocus = !!session && softwareSessionEmbedded(session) && session.window.visible && !session.window.minimized;
 const focused = canFocus && focusSession === sessionId;
 const hasCatalog = !desktopId && data.registrations.length > 0;
 const catalogVisible = hasCatalog && (!registration || (catalogOpen ?? data.registrations.length > 1));
 const firstRun = loaded && !loadError && !desktopId && data.registrations.length === 0;
 useEffect(() => { if (!canFocus || focusSession !== sessionId) setFocusSession(""); }, [canFocus,sessionId,focusSession]);
 useEffect(() => {
  const listener = (event: KeyboardEvent) => {
   if (event.defaultPrevented || event.isComposing || document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
   if (focused && event.key === "Escape") {
    event.preventDefault();
    setFocusSession("");
   }
   if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f" && hasCatalog && !busy) {
    event.preventDefault();
    setFocusSession("");
    setCatalogOpen(true);
    requestAnimationFrame(()=>document.querySelector<HTMLInputElement>(".sw-search input")?.select());
   }
  };
  window.addEventListener("keydown",listener);
  return ()=>window.removeEventListener("keydown",listener);
 }, [focused,hasCatalog,busy]);
 const unknownLaunch = data.history.find(item => item.registration_id === selectedId && item.action === "launch" && item.state === "result_unknown" && !item.session_id);
 const launchBlocked = Boolean(uncertain) || Boolean(unknownLaunch);
 const currentSession = useCallback(() => dataRef.current.sessions.find(item => item.id === idRef.current), []);
 function visibleViewport() {
  const element = viewport.current;
  if (!element) return null;
  const main = element.closest(".software-main")?.getBoundingClientRect();
  const screen = {x: 0, y: 0, width: window.innerWidth, height: window.innerHeight};
  const clip = main ? {x: Math.max(0, main.x), y: Math.max(0, main.y), width: Math.min(main.right, screen.width) - Math.max(0, main.x), height: Math.min(main.bottom, screen.height) - Math.max(0, main.y)} : screen;
  return softwareVisibleViewport(element.getBoundingClientRect(), clip);
 }
 const commitSession = useCallback((next: SoftwareSession) => {
  const current = dataRef.current.sessions;
  const sessions = current.some(item => item.id === next.id) ? current.map(item => item.id === next.id ? next : item) : [...current, next];
  dataRef.current = {...dataRef.current, sessions};
  if (alive.current) setData(dataRef.current);
 }, []);
 const refresh = useCallback(async () => {
  const ticket = ++refreshSequence.current;
  try {
   const next = await listSoftware();
   if (!alive.current || ticket !== refreshSequence.current) return;
   for (const [id, choice] of viewChoices) {
    if (!next.sessions.some(item => item.registration_id === id && item.id === choice.sessionId && softwareSessionActive(item))) viewChoices.delete(id);
   }
   dataRef.current = next; setData(next); setLoaded(true); setLoadError("");
   setUncertain(previous => previous && !next.history.some(item => item.operation_id === previous) ? previous : null);
  } catch (cause) {if (alive.current && ticket === refreshSequence.current) {setLoaded(true); setLoadError(softwareError(cause));}}
 }, []);
 const initializeAndRefresh = useCallback(() => {
  if (initialization.current) return initialization.current;
  bindingReady.current = false; ++refreshSequence.current;
  const pending = (async () => {
   try {
    await initializeSoftwareHost();
    if (!alive.current) return;
    bindingReady.current = true;
    await refresh();
   } catch (cause) {
    if (alive.current) {setLoaded(true); setLoadError(softwareError(cause));}
   }
  })().finally(() => {if (initialization.current === pending) initialization.current = null;});
  initialization.current = pending;
  return pending;
 }, [refresh]);
 useEffect(() => {
  alive.current = true; void initializeAndRefresh();
  void listWorkspaces().then(result => {if (!alive.current) return; if (result.ok) setWorkspaces(result.data); else setWorkspaceError(result.error);});
  const resumeHost = () => {if (!document.hidden) void initializeAndRefresh();};
  window.addEventListener("focus", resumeHost); document.addEventListener("visibilitychange", resumeHost);
  const timer = window.setInterval(() => {if (!document.hidden && !flight.current && bindingReady.current && !initialization.current) void refresh();}, 4000);
  return () => {
   alive.current = false; ++refreshSequence.current; window.clearInterval(timer);
   window.removeEventListener("focus", resumeHost); document.removeEventListener("visibilitychange", resumeHost);
   const old = currentSession();
   if (old && softwareSessionEmbedded(old)) void presentSoftware(old, "independent", crypto.randomUUID()).catch(() => {});
  };
 }, [refresh, currentSession, initializeAndRefresh]);
 useEffect(() => {
  if (desktopId) return;
  if (!selectedId && data.registrations.length) {
   const current = data.sessions.find(softwareSessionEmbedded) ?? data.sessions.find(softwareSessionActive);
   setSelectedId(data.registrations.find(item => item.id === current?.registration_id)?.id ?? data.registrations[0].id);
  }
  if (selectedId && !data.registrations.some(item => item.id === selectedId)) {setSelectedId(""); setSessionId("");}
 }, [data.registrations, data.sessions, selectedId, desktopId]);
 useEffect(() => {
  if (!loaded) return;
  if (!sessions.some(item => item.id === sessionId)) {
   setSessionId(sessions.find(softwareSessionEmbedded)?.id ?? sessions.find(softwareSessionActive)?.id ?? sessions[sessions.length - 1]?.id ?? "");
  }
 }, [loaded, selectedId, data.sessions, sessionId]);
 useEffect(() => {
  if (desktopId || !state?.softwareAccess || !loaded || loadError || busy || dialog || handledAccess.current === locationKey) return;
  handledAccess.current = locationKey;
  const app = permissionRegistration(data, state.softwareAccess);
  if (app) void edit(false, app);
  else if (data.registrations.length) {
   setCatalogOpen(true);
   setAccessNotice("请在软件列表中选择对应的软件，再点「登记与许可」。");
  }
 }, [desktopId,state,locationKey,loaded,loadError,busy,dialog,data]);

 async function run<T>(operation: () => Promise<T>, operationId?: string, close = true): Promise<T | null> {
  if (flight.current) return null;
  flight.current = true; ++refreshSequence.current; setBusy(true); setError("");
  try {
   const value = await operation();
   if (isSoftwareSession(value)) {
    if (!alive.current && softwareSessionEmbedded(value)) await presentSoftware(value, "independent", crypto.randomUUID());
    else commitSession(value);
   }
   if (alive.current) {if (close) setDialog(null); await refresh();}
   return value;
  } catch (cause) {
   if (alive.current) {
    setError(softwareError(cause));
    if (operationId && cause instanceof SoftwareApiError && cause.uncertain) setUncertain(operationId);
    await refresh();
   }
   return null;
  } finally {flight.current = false; if (alive.current) setBusy(false);}
 }
 async function present(mode: "embedded" | "independent" | "focus", resize = false, target = currentSession()): Promise<SoftwareSession | null> {
  if (!target || !softwareSessionActive(target)) return null;
  if (flight.current) return null;
  if (mode === "embedded" && !resize) viewport.current?.scrollIntoView({block: "nearest"});
  const bounds = mode === "embedded" ? visibleViewport() : undefined;
  if (mode === "embedded" && !bounds) {setError("显示区域过小；请调整窗口后再嵌入。"); return null;}
  const operationId = crypto.randomUUID();
  const promise = run(async () => {
   if (mode === "embedded" && !resize) await initializeSoftwareHost();
   return presentSoftware(target, mode, operationId, bounds ?? undefined);
  }, operationId, !resize);
  presentation.current = promise;
  try {
   const reply = await promise;
   if (!alive.current) return null;
   // Recheck for dialogs that opened during a native mount.
   if (reply && softwareSessionEmbedded(reply) && (document.hidden || idRef.current !== reply.id || document.querySelector('[role="dialog"], [role="alertdialog"]'))) {
    const latest = dataRef.current.sessions.find(item => item.id === reply.id) ?? reply;
    const restoreId = crypto.randomUUID();
    return await run(() => presentSoftware(latest, "independent", restoreId), restoreId, false);
   }
   return reply;
  } finally {if (presentation.current === promise) presentation.current = null;}
 }
 async function prepareDialog(next: SoftwareDialog, operationId = "") {
  if (flight.current) return;
  const current=currentSession();
  if (current && softwareSessionEmbedded(current)) {
   if (next==="details" || next==="history") {
    if (!await detachForDialog(current)) return;
   } else if (!await present("independent")) return;
  }
  if (next === "launch") { setRoute("auto"); setApprovedLaunch(registration ? {...registration} : null); }
  if (next === "delete") setRemovingRegistration(registration ? {...registration} : null);
  if (next === "review-launch") setLaunchOperationId(operationId);
  setError(""); setReviewed(false); setDialog(next);
 }
 useEffect(() => {
  if (!registration || !session || !reopen.current || reopen.current !== session.id) return;
  reopen.current = "";
  if (registration.adapter!=="wechat" && data.available && !document.hidden && softwareCanRemount(session)) {
   void present("embedded", false, session);
  }
 }, [registration?.id, session?.id]);
 // A native window must detach for a modal.
 useEffect(() => {
  const observer = new MutationObserver(() => {
   const current = currentSession();
   if (document.querySelector('[role="dialog"], [role="alertdialog"]') && !current?.window.minimized && softwareSessionEmbedded(current) && !flight.current) void present("independent");
  });
  observer.observe(document.body, {childList: true, subtree: true});
  const hide = () => {
   const current = currentSession();
   if (document.hidden && !current?.window.minimized && softwareSessionEmbedded(current) && !flight.current) void present("independent");
  };
  document.addEventListener("visibilitychange", hide);
  return () => {observer.disconnect(); document.removeEventListener("visibilitychange", hide);};
 }, [currentSession]);
 useEffect(() => {
  if (!softwareSessionEmbedded(session) || !viewport.current) return;
  let timer = 0, disposed = false, last = "";
  const update = () => {
   window.clearTimeout(timer);
   timer = window.setTimeout(() => {
    const current = currentSession();
    if (disposed || flight.current || !viewport.current || !current?.window.visible || current.window.minimized || !softwareSessionEmbedded(current)) return;
    const bounds = visibleViewport();
    if (!bounds) {void present("independent"); return;}
    const signature = JSON.stringify(bounds);
    if (!bounds || signature === last) return;
    void present("embedded", true).then(reply => {if (reply) last = signature;});
   }, 120);
  };
  const observer = new ResizeObserver(update); observer.observe(viewport.current);
  window.addEventListener("resize", update); window.addEventListener("scroll", update, true); update();
  return () => {disposed = true; window.clearTimeout(timer); observer.disconnect(); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true);};
 }, [session?.id, session?.state, session?.window.mode, session?.window.visible, session?.window.minimized]);

 async function selectRegistration(id: string) {
  if (flight.current) return;
  setAccessNotice("");
  if (matchMedia("(max-width: 760px)").matches) setCatalogOpen(false);
  if (id === selectedId) return;
  if (softwareSessionEmbedded(currentSession()) && !await present("independent")) return;
  setSelectedId(id); setSessionId(viewChoices.get(id)?.sessionId ?? ""); setError("");
 }
 async function changeMode(mode: "embedded" | "independent" | "focus") {
  const next = await present(mode);
  if (next && softwareSessionActive(next)) {
   viewChoices.set(next.registration_id, {sessionId: next.id, independent: !softwareSessionEmbedded(next)});
  }
 }
 const [manualMove,setManualMove] = useState<{id:string;destination:string}>();
 const [restoreSlot,setRestoreSlot] = useState("");
 async function detachForDialog(target: SoftwareSession | undefined) {
  if (!target || !softwareSessionEmbedded(target)) return target;
  const detached = await present("independent",false,target);
  if (detached && alive.current) sessionStorage.setItem("sw-slot-"+target.id,"embedded");
  return detached;
 }
 function restoreSlotAfterClose(id: string) {
  if (sessionStorage.getItem("sw-slot-"+id)) setRestoreSlot(id);
 }
 useEffect(() => {
  if (!restoreSlot || desktopSession || dialog || busy || flight.current) return;
  setRestoreSlot("");
  if (!session || session.id !== restoreSlot || session.window.mode !== "independent" || uncertain) return;
  sessionStorage.removeItem("sw-slot-"+session.id);
  if (!document.hidden && softwareCanRemount(session)) void changeMode("embedded");
 }, [restoreSlot,desktopSession,dialog,busy,session,uncertain]);
 function closeLocation() {
  setManualMove(undefined);
  setDesktopSession(""); setError("");
  restoreSlotAfterClose(desktopSession);
 }
 async function openDesktopOptions() {
  if (!session || flight.current || !await detachForDialog(session)) return;
  setError(""); setDesktopSession(session.id);
 }
 function arrived(reply: SoftwareSession, destination?: string) {
  if (!alive.current || idRef.current !== reply.id) return;
  setManualMove(undefined); setError("");
  showToast(reply.window.mode==="virtual"?"已移到虚拟桌面":"已确认窗口位置","success");
  viewChoices.set(reply.registration_id,{sessionId:reply.id,independent:true});
  setDesktopSession("");
  if (reply.window.mode === "virtual" && destination && destination!=="new") {
   sessionStorage.setItem("sw-desktop-"+reply.id,destination);
  } else if (reply.window.mode === "independent") {
   if (sessionStorage.getItem("sw-slot-"+reply.id)) restoreSlotAfterClose(reply.id);
   else void changeMode("focus");
  }
 }
 async function transfer(target: SoftwareSession, destination: string, operation: string) {
  setManualMove(undefined);
  try {
   return await moveSoftwareDesktop(target,destination,operation);
  } catch (cause) {
   if (cause instanceof SoftwareApiError && cause.code==="desktop_move_refused") {
    setManualMove({id:target.id,destination});
   }
   throw cause;
  }
 }
 async function placeWindow(destination?:string) {
  if (!session || (desktopSession && desktopSession!==session.id)) return;
  const id=crypto.randomUUID();
  const reply=await run(()=> destination ? transfer(session,destination,id) : visitSoftwareDesktop(session,id),id,false);
  if(reply) arrived(reply,destination);
 }
 async function switchDesktop(fresh?:SoftwareSession){
  const target=fresh??currentSession();
  if(!target || (!fresh&&target.id!==session?.id) || flight.current) return;
  if(target.window.mode==="isolated") return placeWindow();
  const detached=await detachForDialog(target);
  if(!detached || !alive.current) return;
  const op=crypto.randomUUID();
  let choosing=false;
  const next=await run(async()=>{
   const list=await getSoftwareDesktops(detached);
   const choice=quickDestination(list,detached.window.mode,sessionStorage.getItem("sw-desktop-"+detached.id));
   if(!choice){
    choosing=true;
    setDesktopSession(detached.id);
    return null;
   }
   const moved=await transfer(detached,choice,op);
   sessionStorage.setItem("sw-desktop-"+detached.id,list.choices.find(d=>d.selected && !d.host)?.id??choice);
   return moved;
  },op,false);
  if(next) arrived(next,sessionStorage.getItem("sw-desktop-"+detached.id) ?? undefined);
  else if(!choosing && alive.current) setDesktopSession(detached.id);
 }
 async function setPreview(enabled:boolean) {
  if (!session || desktopSession!==session.id) return;
  const success=await run(async()=>{
   if (enabled) await setWorkbenchOpen(true);
   return pinSoftwarePreview(session,enabled);
  },undefined,false);
  if(success) {
   closeLocation();
   if(window.__TAURI_INTERNALS__) {
    void import("@tauri-apps/api/event").then(({emitTo})=>emitTo("desktop-widget","software-preview:changed")).catch(()=>{});
   }
  }
 }
 async function selectSession(id: string) {
  if (flight.current || id === sessionId) return;
  if (softwareSessionEmbedded(currentSession()) && !await present("independent")) return;
  idRef.current = id;
  setSessionId(id); setError("");
  const next = dataRef.current.sessions.find(item => item.id === id && item.registration_id === selectedId);
  if (!next || !softwareSessionActive(next)) return;
  viewChoices.set(selectedId, {sessionId: id, independent: false});
  if (desktopId && registration?.adapter!=="wechat" && softwareCanRemount(next)) await present("embedded", false, next);
 }
 async function edit(create = false, app = registration) {
  if (!create && !app) return;
  const target=currentSession();
  if (target && softwareSessionEmbedded(target) && !await detachForDialog(target)) return;
  if (!alive.current) return;
  if (!create && app && app.id !== selectedId) {
   setSelectedId(app.id);
   setSessionId("");
  }
  setAccessNotice("");
  setDraft(create ? emptySoftwareDraft() : softwareRegistrationDraft(app!));
  setEditingRegistration(create ? undefined : {...app!});
  setError(""); setDialog(create ? "create" : "edit");
 }
 async function discover(rescan = false) {
  if (!registration) return;
  if (softwareSessionEmbedded(currentSession()) && !await present("independent")) return;
  const reply = await run(() => discoverSoftware(registration.id), undefined, false);
  if (!reply || !alive.current) return;
  if (!rescan && reply.candidates.length === 1 && !launchBlocked && !softwareWindowOwner(reply.candidates[0], dataRef.current.sessions)) {
   await connectWindow(registration.id, reply.candidates[0], true);
   return;
  }
  setCandidates(reply.candidates);
  setCandidate("");
  setDialog("discover");
 }

 async function connectWindow(registrationId: string, window: SoftwareCandidate, embed: boolean) {
  const operationId = crypto.randomUUID();
  const next = await run(() => attachSoftware(registrationId, window.identity, operationId), operationId);
  if (!next || !alive.current) return;
  idRef.current = next.id;
  setSessionId(next.id);
  viewChoices.set(registrationId, {sessionId: next.id, independent: false});
  if (embed && registration?.adapter!=="wechat" && softwareCanRemount(next)) await present("embedded", false, next);
 }
 async function confirm() {
  if (!registration) return;
  if (dialog==="close-wechat" && session) {
   const op=crypto.randomUUID(); const closed=await run(()=>closeWechatWindow(session,op),op);
   if(closed)showToast(closed.window.mode==="closed"?"微信窗口已关闭":"微信窗口已收起","success");
  } else if (dialog === "discover") {
   const chosen = candidates.find(item => item.identity.hwnd === candidate);
   if (!chosen || launchBlocked || softwareWindowOwner(chosen, dataRef.current.sessions)) return;
   await connectWindow(registration.id, chosen, Boolean(desktopId));
  } else if (dialog === "launch") {
   if (launchBlocked || !approvedLaunch) return;
   const operationId = crypto.randomUUID();
   const next = await run(() => launchSoftware(approvedLaunch, operationId, chooseRoute(route,approvedLaunch)==="isolated"), operationId);
   if (next && alive.current) {
    idRef.current = next.id;
    setSessionId(next.id);
    viewChoices.set(registration.id, {sessionId: next.id, independent: false});
    if(route==="away"&&next.window.mode==="independent")await switchDesktop(next);
    else if (desktopId && registration?.adapter!=="wechat" && softwareCanRemount(next)) await present("embedded", false, next);
   }
  } else if (dialog === "delete" && removingRegistration) await run(() => deleteSoftware(removingRegistration));
  else if (dialog === "review-launch" && reviewed && launchOperationId) {
   const reply = await run(() => acknowledgeSoftwareLaunch(registration.id, launchOperationId));
   if (reply !== null) setUncertain(null);
  }
  else if (dialog === "release" && session) {
   const operationId = crypto.randomUUID(); await run(() => releaseSoftware(session, operationId), operationId);
  } else if (dialog === "review" && session && reviewed) await run(() => acknowledgeSoftware(session));
 }
 async function readChat(crop=false) {
  const target=currentSession();
  if(!registration||!target||flight.current)return;
  const source=await run(async()=>{
   if(!crop&&registration.allow_content)return {chat:await readWechatConversation(target),sessionId:target.id,generation:target.generation,revision:registration.revision};
   return readWechatFrame(target);
  },undefined,false);
  if(!source||!alive.current||currentSession()?.id!==target.id)return;
  if(softwareSessionEmbedded(currentSession())){
   const detached=await present("independent",false,target);
   if(!detached)return;
   if("chat" in source)source.generation=detached.generation;
  }
  setChatSource(source);
 }
 async function save(selected?:Program) {
  const value = validateSoftwareDraft(draft);
  if (!value.value) {setError(value.error ?? "登记无效"); return;}
  const next = await run(() => saveSoftware({...value.value!, workspace_id: value.value!.workspace_id || null}, dialog === "edit" ? editingRegistration : undefined));
  if (next) {
   if(dialog==="create" && selected?.identity){
    setSelectedId(next.id);
    const op=crypto.randomUUID();
    const attached=await run(()=>attachSoftware(next.id,selected.identity!,op),op,false);
    if(attached){idRef.current=attached.id;setSessionId(attached.id);viewChoices.set(next.id,{sessionId:attached.id,independent:true});}
    else setAccessNotice("已登记软件，窗口连接未完成。请点击「连接软件」重新选择。");
   }
   if (dialog==="edit") restoreSlotAfterClose(sessionId);
   if (desktopId && next.id !== desktopId) navigate("/desktop/apps/" + encodeURIComponent(next.id));
   else setSelectedId(next.id);
  }
 }
 async function grantCurrent(){
  if (!registration) return;
  const operate = data.approval_mode==="full_access";
  if (!operate && registration.adapter!=="wechat") return;
  const draft=softwareRegistrationDraft(registration);
  const granted=await run(()=>saveSoftware({...draft,workspace_id:draft.workspace_id||null,
    allow_observe:true,allow_content:true,allow_actions:operate || draft.allow_actions},registration));
  if(granted) setAccessNotice("已允许 AI "+(operate?"读取和操作":"读取")+"「"+granted.name+"」。"+(session?.state==="stopped"?"会话已停止，恢复后生效。":"可在「登记与许可」中随时关闭。"));
 }
 const monitor=data.monitors?.find(item=>item.registration_id===registration?.id);
 async function monitorChange(enabled:boolean){
  if(!registration)return;
  const reported=await run(()=>setSoftwareMonitor(registration.id,enabled,session?.id),undefined,false);
  if(!reported || !alive.current)return;
  setData(previous=>({...previous,monitors:reported}));
  const confirmed=reported.find(item=>item.registration_id===registration.id);
  if(enabled ? confirmed?.session_id!==session?.id : !!confirmed) setError("监管状态未确认，请刷新核对。");
 }
 const supervision=registration && <SoftwareSupervision registration={registration} session={session} monitor={monitor}
   busy={busy || !data.available} change={enabled=>void monitorChange(enabled)}
   edit={dialog==="details"?()=>void edit():undefined} reconnect={()=>void discover()}/>;
 const createButton = (prominent = false) => <Button size={prominent ? "md" : "sm"} aria-label="登记软件" title="登记软件"
  className="sw-register" loadingLabel="" disabled={busy} onClick={() => void edit(true)}>
  <Plus size={17} aria-hidden="true"/><span className={prominent ? "" : "software-action-label"}>登记软件</span>
 </Button>;
 return <SoftwareMountShell desktop={Boolean(desktopId)} desktopTitle={registration?.name ?? "软件窗口"} focused={focused}
  onCommand={button => { dialogTrigger.current = button; }}
  tabs={desktopId && <DesktopPageTabs data={data} selected={desktopId} beforeLeave={async () => {
   if (flight.current) return false;
   return !softwareSessionEmbedded(currentSession()) || Boolean(await present("independent"));
  }}/>}
  actions={<>
   {hasCatalog && <Button size="sm" iconOnly variant="ghost" aria-label="软件列表" title={catalogVisible ? "收起软件列表" : "展开软件列表"}
    aria-controls={catalogVisible ? "software-catalog" : undefined} aria-expanded={catalogVisible}
    disabled={!registration || busy} onClick={() => setCatalogOpen(!catalogVisible)}><PanelLeft size={17} /></Button>}
   <Button size="sm" variant="ghost" iconOnly disabled={busy || refreshing || !loaded} onClick={async()=>{
    setRefreshing(true);
    try {await initializeAndRefresh();} finally {if (alive.current) setRefreshing(false);}
   }} aria-label="刷新软件状态" title="刷新软件状态"><RefreshCw className={refreshing ? "sw-spinning" : ""} size={16} /></Button>
   {loaded && !firstRun && !loadError && createButton()}
  </>}>
  {!loaded ? <div className="software-loading" role="status"><span className="sr-only">正在读取软件</span>
   <Skeleton className="h-16"/><Skeleton className="min-h-32 flex-1"/></div>
   : <div className="software-workspace">
   {catalogVisible && <SoftwareLibrary data={data} selected={selectedId} busy={busy} query={query}
    setQuery={setQuery} workspaces={workspaces} workspace={workspaceFilter} setWorkspace={setWorkspaceFilter}
    onSelect={id => void selectRegistration(id)}/>}
   <div className="software-main">
    {accessNotice && <p className="software-notice" role="status">{accessNotice}</p>}
    {loadError && <ErrorState title="软件状态读取失败" description={loadError} action={<Button size="sm" onClick={() => void initializeAndRefresh()}>重试读取</Button>} />}
    {workspaceError && <p role="status" className="software-notice">项目列表读取失败：{workspaceError}。原有关联保留，不自动更换项目。</p>}
     {!data.available && !loadError && <p className="software-notice" role="status">连接、启动和挂载软件需要 Windows 桌面客户端。你仍可以管理登记。</p>}
    {error && !dialog && <ErrorState title="操作未完成" description={error} />}
    {uncertain && <div className="software-unknown" role="status"><p>请求响应不确定，请先刷新核对原窗口与操作记录；不自动重试。</p><p>原操作 ID：{uncertain}</p><Button size="sm" variant="secondary" disabled={busy} onClick={() => void refresh()}>刷新核对记录</Button></div>}
    {unknownLaunch && <div className="software-unknown" role="status">
      <p>启动结果待核实。请检查任务栏和操作记录。</p>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void prepareDialog("review-launch", unknownLaunch.operation_id)}>核对启动结果…</Button>
    </div>}
    {registration ? <SoftwareSessionPanel registration={registration} session={session} sessions={sessions} available={data.available} busy={busy} uncertain={launchBlocked} evidence={evidence}
      viewport={viewport} focused={focused} onFocusChange={canFocus ? ()=>setFocusSession(focused ? "" : sessionId) : undefined}
      onDesktop={()=>void openDesktopOptions()} onSwitchDesktop={()=>void switchDesktop()} fullAccess={data.approval_mode==="full_access"} onGrantAccess={()=>void grantCurrent()}
      monitor={monitor}
      onReadChat={() => void readChat()} onCrop={()=>void readChat(true)} rules={registration&&data.rules?.[registration.id]} refresh={refresh}
      onMonitorChange={enabled=>void monitorChange(enabled)}
      onSession={id => void selectSession(id)} onDiscover={() => void discover()} onLaunch={() => {if (!launchBlocked) void prepareDialog("launch");}}
      onEdit={() => void edit()} onHistory={() => void prepareDialog("history")} onDelete={() => void prepareDialog("delete")} onDetails={() => void prepareDialog("details")}
      onMode={mode => void changeMode(mode)} onStop={() => {const target = currentSession(); if (target) void run(() => stopSoftware(target));}}
      onResume={() => {const target = currentSession(); if (target) void run(() => resumeSoftware(target));}}
      onCloseWechat={()=>void prepareDialog("close-wechat")} onRelease={() => void prepareDialog("release")} onReview={() => void prepareDialog("review")} />
     : desktopId && !loadError ? <EmptyState title="此软件登记已不可用" description="返回图标页查看当前档案中的软件。" />
     : firstRun ? <section className="sw-welcome" aria-labelledby="software-welcome">
       <SoftwareArtwork scene="start"/>
       <h2 id="software-welcome">尚未登记软件</h2>
       <p>直接选择正在运行的窗口，<br/>连接后可移到其他桌面或移回。</p>
       {createButton(true)}
       <small><ShieldCheck size={15} aria-hidden="true"/>登记后，AI 观察与操作权限默认关闭</small>
      </section> : null}
   </div>
  </div>}
  {chatSource&&"chat" in chatSource&&session&&registration&&session.id===chatSource.sessionId&&session.generation===chatSource.generation&&registration.revision===chatSource.revision&&session.state==="active"&&<ReadingReview chat={chatSource.chat} session={session} frameAllowed={!data.rules?.[registration.id]?.conversations.length} onClose={()=>setChatSource(null)} onUse={text=>{setChatSource(null);navigate("/chat",{state:{suggestedText:chatExcerptDraft(text,true)}})}}/>}
  {chatSource&&"png" in chatSource&&<WechatExcerptDialog returnFocusRef={dialogTrigger} source={chatSource} onClose={()=>setChatSource(null)} onUse={text => {setChatSource(null); navigate("/chat", {state: {suggestedText: chatExcerptDraft(text)}});}}/>}
  {(dialog === "create" || dialog === "edit") && <SoftwareRegistrationDialog supervision={dialog==="edit" && editingRegistration?.id===registration?.id ? supervision:undefined} fullAccess={data.approval_mode==="full_access"} returnFocusRef={dialogTrigger} registration={dialog === "edit" ? editingRegistration : undefined} draft={draft} workspaces={workspaces} active={dialog === "edit" && sessions.some(softwareSessionActive)} busy={busy} error={error} onDraft={setDraft} onSave={selected => void save(selected)} onClose={() => {setDialog(null);restoreSlotAfterClose(sessionId);}} />}
  {registration && session && session.id===desktopSession && <SoftwareDesktopDialog returnFocusRef={dialogTrigger}
    registration={registration} session={session} pinned={data.preview_session_id} busy={busy} error={error}
    manualTarget={manualMove?.id===session.id ? manualMove.destination : undefined}
    onConfirmed={destination=>arrived(session,destination)}
    onReconnect={()=>{setDesktopSession("");setManualMove(undefined);void discover(true);}}
    onRestore={()=>session.state==="stopped"?void run(()=>resumeSoftware(session)):void present("focus")}
    onClose={closeLocation} onVisit={()=>void placeWindow()}
    onMove={id=>void placeWindow(id)} onPreview={enabled=>void setPreview(enabled)} />}
  {registration && <SoftwareDialogs supervision={supervision} returnFocusRef={dialogTrigger} dialog={dialog} route={route} onRoute={setRoute} isolated={chooseRoute(route,registration)==="isolated"} onIsolated={v=>setRoute(v?"isolated":"host")}
   registration={dialog === "launch" && approvedLaunch ? approvedLaunch : dialog === "delete" && removingRegistration ? removingRegistration : registration}
   session={session} sessions={data.sessions} candidates={candidates} candidate={candidate} onCandidate={setCandidate}
   onRescan={() => void discover(true)} onLaunch={sessions.some(softwareSessionActive) ? undefined : () => void prepareDialog("launch")}
   history={softwareHistory(data.history, registration.id)}
   evidence={evidence}
   busy={busy} error={error} reviewed={reviewed} onReviewed={setReviewed} launchOperationId={launchOperationId} mutationBlocked={launchBlocked}
   onReviewLaunch={id => {setLaunchOperationId(id); setReviewed(false); setDialog("review-launch");}}
   onClose={() => {if(dialog==="history" || dialog==="details") restoreSlotAfterClose(sessionId);setDialog(null);}} onConfirm={() => void confirm()} />}
 </SoftwareMountShell>;
}

