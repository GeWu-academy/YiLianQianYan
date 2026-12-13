export const desktopPanels = [
  ["widgets", "桌面组件"], ["icons", "图标排序"], ["folders", "桌面收纳"],
  ["theme", "壁纸"], ["pet", "桌宠"], ["studio", "VTube Studio"], ["rainmeter", "Rainmeter"],
] as const;
export type DesktopSettingsTab = typeof desktopPanels[number][0];
export function panelFromSearch(value: string | null): DesktopSettingsTab | null {
  return desktopPanels.find(([id]) => id === value)?.[0] ?? null;
}
