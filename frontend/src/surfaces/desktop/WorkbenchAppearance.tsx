import { type Appearance } from "./desktopAppearance";
import { DesktopStylePopover } from "./DesktopStylePopover";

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
