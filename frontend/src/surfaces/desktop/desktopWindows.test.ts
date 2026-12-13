import { afterEach, expect, it, vi } from "vitest";
import { closeOnHomeKey, isDesktopHome, onDesktopNavigate, openDesktopWindow } from "./desktopWindows";

const bridge = vi.hoisted(() => ({
  read: vi.fn(),
  listen: vi.fn(),
  label: "main",
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.read }));
vi.mock("@tauri-apps/api/event", () => ({ listen: bridge.listen }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({label: bridge.label}) }));

afterEach(() => {
  vi.unstubAllGlobals();
  bridge.label = "main";
  bridge.read.mockReset();
});

function windowFixture(label: string, enabled: boolean) {
  bridge.label = label;
  vi.stubGlobal("window", {__TAURI_INTERNALS__: {}});
  vi.stubGlobal("localStorage", {getItem: (key: string) => key === closeOnHomeKey && enabled ? "true" : null});
}

it("closes only the originating work window after main accepts a home handoff", async () => {
  windowFixture("work-chat", true);
  await openDesktopWindow("/desktop", {source:"nav"});
  expect(bridge.read.mock.calls).toEqual([
    ["desktop_window_open",{route:"/desktop",state:{source:"nav", returningWorkWindow:"chat"}}],
    ["desktop_window_control",{moduleId:"chat",action:"close"}],
  ]);
});

it("leaves the work window open if the destination fails", async () => {
  windowFixture("work-knowledge", true);
  bridge.read.mockRejectedValueOnce(new Error("unavailable"));
  await expect(openDesktopWindow("/desktop")).rejects.toThrow("unavailable");
  expect(bridge.read).toHaveBeenCalledTimes(1);
});

it.each([
  ["work-settings",false,"/desktop"], ["main",true,"/desktop"], ["work-chat",true,"/desktop/apps/program"],
  ["work-unknown",true,"/desktop"], ["work-memory",true,"/chat"],
] as const)("keeps %s when preference=%s and route=%s", async (label, enabled, route) => {
  windowFixture(label,enabled);
  await openDesktopWindow(route);
  expect(bridge.read).toHaveBeenCalledTimes(1);
  expect(bridge.read).toHaveBeenCalledWith("desktop_window_open",{route,state:undefined});
});

it("recognizes the home route without matching software pages", () => {
  expect(isDesktopHome("/desktop?panel=widgets")).toBe(true);
  expect(isDesktopHome("/desktop/#recent")).toBe(true);
  expect(isDesktopHome("/desktop/apps/demo")).toBe(false);
});

it("delivers startup state and keeps rapid deep links in the order the native window consumed them", async () => {
  let notify!: () => Promise<void>;
  let finishFirst!: (value: unknown) => void;
  const stop = vi.fn();
  bridge.listen.mockImplementation(async (_event, handler) => { notify = handler; return stop; });
  bridge.read
    .mockResolvedValueOnce({ route: "/chat", state: { suggestedText: "草稿" } })
    .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce({ route: "/chat/second" });
  const navigate = vi.fn();
  const remove = await onDesktopNavigate(navigate);
  expect(navigate).toHaveBeenCalledWith("/chat", { suggestedText: "草稿" });
  const first = notify();
  const second = notify();
  await Promise.resolve();
  finishFirst({ route: "/chat/first" });
  await Promise.all([first, second]);
  expect(navigate.mock.calls.map(([route]) => route)).toEqual(["/chat", "/chat/first", "/chat/second"]);
  remove();
  expect(stop).toHaveBeenCalledOnce();
});
