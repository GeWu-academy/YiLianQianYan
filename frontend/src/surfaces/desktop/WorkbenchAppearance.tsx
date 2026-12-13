import { type Appearance, useWorkbenchAppearance } from "./desktopAppearance";
import { AppearanceControls, DesktopStylePopover } from "./DesktopStylePopover";

export type { Appearance } from "./desktopAppearance";
export { appearanceStyle, useWorkbenchAppearance } from "./desktopAppearance";

export function AppearancePicker({ value, onChange, disabled, backgroundPage }: {
  value: Appearance;
  backgroundPage?: string;
  onChange: (value: Appearance) => void;
  disabled?: boolean;
}) {
  return <DesktopStylePopover value={value} onChange={onChange} disabled={disabled} backgroundPage={backgroundPage}/>;
}

export function WorkbenchAppearanceSettings({ scope }: { scope: string }) {
  const { appearance, save } = useWorkbenchAppearance(scope);
  return <section className="dw-style-inline" aria-label="桌面样式">
    <AppearanceControls value={appearance} onChange={save}/>
  </section>;
}
