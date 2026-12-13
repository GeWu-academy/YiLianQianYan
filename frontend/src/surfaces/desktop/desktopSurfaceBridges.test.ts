import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationActivity } from "../../features/execution/conversationRuntime";
import { useDesktopPetChatActivity, useDesktopPetChatBridge } from "./desktopPetChat";
import { useDesktopWorkbenchBridge } from "./desktopWorkbenchBridge";

type Listener = (event: { payload: unknown }) => unknown;
type ActivityListener = (activity: ConversationActivity) => void;
const bridge = vi.hoisted(() => ({
  cleanups: [] as Array<() => void>,
  listeners: new Map<string, Listener>(),
  activityListeners: [] as ActivityListener[],
  module: null as string | null,
  open: vi.fn(async (_route: string) => {}),
  navigate: vi.fn(),
  request: vi.fn(),
  subscribeEvents: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("react", () => ({
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) bridge.cleanups.push(cleanup);
  },
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => bridge.navigate }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: Listener) => {
    bridge.listeners.set(name, listener);
    return () => bridge.listeners.delete(name);
  },
}));
vi.mock("./desktopWorkbenchApi", () => ({ WORKBENCH_SIGNALS: "workbench-test-signals" }));
vi.mock("./desktopWindows", () => ({
  openDesktopWindow: bridge.open,
  currentDesktopWindowModule: () => bridge.module,
}));
vi.mock("../../api/productManagement", () => ({ managementRequest: bridge.request }));
vi.mock("../../api/events", () => ({ subscribeToEvents: bridge.subscribeEvents }));
vi.mock("../../components/ui", () => ({ showToast: bridge.toast }));
vi.mock("../../components/ui/CyreneToast", () => ({ showToast: bridge.toast }));
vi.mock("../../features/execution/chatRuntime", () => ({
  chatRuntime: {
    currentActivity: () => "idle",
    subscribeActivity: (listener: ActivityListener) => {
      bridge.activityListeners.push(listener);
      return () => bridge.activityListeners.splice(bridge.activityListeners.indexOf(listener), 1);
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  bridge.module = null;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
});
afterEach(() => {
  for (const stop of bridge.cleanups.splice(0).reverse()) stop();
  bridge.listeners.clear();
  vi.unstubAllGlobals();
});

describe("desktop card navigation and pet activity bridges", () => {
  it.each([
    ["/chat/c-1", "conversation", "c-1"],
    ["/workspaces/w-1", "workspace", "w-1"],
    ["/system?card=approvals&approval=p-1", "approval", "p-1"],
  ])("resolves %s against its source profile before opening the work window", async (route, kind, id) => {
    let resolve!: (value: { route: string }) => void;
    bridge.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    useDesktopWorkbenchBridge(true);
    const received = bridge.listeners.get("desktop-workbench:navigate")!;
    const pending = received({ payload: { scope:"current-profile", route } });
    expect(bridge.request).toHaveBeenCalledWith("POST", "/api/desktop/workbench/open", {
      scope:"current-profile", kind, resource_id:id,
    });
    expect(bridge.open).not.toHaveBeenCalled();
    resolve({route});
    await pending;
    expect(bridge.open).toHaveBeenCalledExactlyOnceWith(route);
    expect(bridge.navigate).not.toHaveBeenCalled();
  });

  it("drops stale or changed results and leaves the desktop at home when the record disappears", async () => {
    useDesktopWorkbenchBridge(true);
    const received = bridge.listeners.get("desktop-workbench:navigate")!;
    const hint = {payload:{scope:"p",route:"/workspaces/w"}};
    let resolve!: (value: { route: string }) => void;
    bridge.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = received(hint);
    window.dispatchEvent(new Event("yilian:profile-transition"));
    resolve({route:hint.payload.route});
    await pending;
    bridge.request.mockResolvedValueOnce({route:"/workspaces/different"});
    await received(hint);
    bridge.request.mockRejectedValueOnce(new Error("missing record"));
    await received(hint);
    expect(bridge.open).not.toHaveBeenCalled();
    expect(bridge.navigate).not.toHaveBeenCalled();
    expect(bridge.toast).toHaveBeenCalledOnce();
  });

  it("relays current chat activity to the pet and opens chat only on an explicit pet action", async () => {
    useDesktopPetChatBridge(true);
    bridge.module = "chat";
    useDesktopPetChatBridge(false);
    const observed = vi.fn();
    bridge.subscribeEvents.mockImplementationOnce((_onEvent, _onError, onStatus) => {
      onStatus("connected");
      return new AbortController();
    });
    bridge.request.mockResolvedValueOnce({low_memory:false});
    const pressure = vi.fn();
    useDesktopPetChatActivity(observed, vi.fn(), pressure);
    await vi.waitFor(() => expect(pressure).toHaveBeenCalledWith(false));
    await vi.waitFor(() => expect(observed).toHaveBeenCalledWith("idle"));

    // The first subscription is the desktop runtime. Only the work window emits these changes.
    expect(bridge.activityListeners).toHaveLength(2);
    const publishFromChat = bridge.activityListeners[1];
    for (const state of ["thinking","speaking","waiting","succeeded"] as const) {
      publishFromChat(state);
      await vi.waitFor(() => expect(observed).toHaveBeenCalledWith(state));
    }
    expect(observed.mock.calls.every(([value]) => typeof value === "string")).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(observed).toHaveBeenLastCalledWith("idle"));
    expect(bridge.request).toHaveBeenCalledExactlyOnceWith("GET", "/api/v1/resources/policy");
    expect(bridge.subscribeEvents).toHaveBeenCalledOnce();
    expect(bridge.navigate).not.toHaveBeenCalled();
    expect(bridge.open).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(bridge.listeners.has("desktop-pet:open-chat")).toBe(true));
    await bridge.listeners.get("desktop-pet:open-chat")!({payload:null});
    expect(bridge.open).toHaveBeenCalledExactlyOnceWith("/chat");
    expect(bridge.navigate).not.toHaveBeenCalled();
  });
});
