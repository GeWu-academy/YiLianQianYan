import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function exerciseWindowPlacement({ native, control, openApp, until, report, profile }) {
  const row = title => native().windows.find(win => win.title === title + " · 忆涟千言");
  const settings = row("设置");
  const spaces = row("空间");
  assert.ok(settings && spaces);
  const [x, y, right, bottom] = settings.work;
  const width = right - x, height = bottom - y;
  control("place", settings.hwnd, x + 12, y + 16, Math.round(width * .69), Math.round(height * .72));
  control("place", spaces.hwnd, x + 43, y + 32, Math.round(width * .76), Math.round(height * .80));
  const original = { settings: row("设置"), spaces: row("空间") };
  assert.notDeepEqual(original.settings.normal, original.spaces.normal);
  control("maximize", settings.hwnd);
  await until("maximized settings", () => row("设置")?.maximized);
  control("minimize", spaces.hwnd);
  await until("minimized spaces", () => row("空间")?.minimized);
  control("close", settings.hwnd);
  await until("settings closed from maximized", () => !row("设置"));
  control("close", spaces.hwnd);
  await until("spaces closed from minimized", () => !row("空间"));
  await openApp("空间");
  const reopenedSpaces = await until("restored spaces geometry", () => {
    const win = row("空间");
    return win?.visible && !win.minimized && JSON.stringify(win.normal) === JSON.stringify(original.spaces.normal) && win;
  });
  await openApp("设置");
  const reopenedSettings = await until("restored maximized settings", () => {
    const win = row("设置");
    return win?.maximized && win;
  });
  control("restore", reopenedSettings.hwnd);
  const restored = await until("maximized settings restores its normal bounds", () => {
    const win = row("设置");
    return win && !win.maximized && JSON.stringify(win.normal) === JSON.stringify(original.settings.normal) && win;
  });
  control("close", restored.hwnd);
  await until("settings placement saved", () => !row("设置"));
  const path = join(profile, "data", "window-positions", "settings.json");
  const saved = JSON.parse(await readFile(path, "utf8"));
  // Simulate a persisted location for a monitor that is no longer connected.
  await writeFile(path, JSON.stringify({ ...saved, monitor: "isolated-test-missing-display", x: 50000, y: -9000 }));
  await openApp("设置");
  const corrected = await until("missing monitor is corrected within the current work area", () => {
    const win = row("设置");
    if (!win?.visible || !win.normal || !win.work) return false;
    const [left, top, right, bottom] = win.normal;
    const [ox, oy] = win.monitor;
    const [wx, wy, wr, wb] = win.work;
    return left >= ox && top >= oy && right <= ox + wr - wx && bottom <= oy + wb - wy && win;
  });
  report.native.positions = {original, reopenedSpaces, reopenedSettings, restored, corrected};
}
