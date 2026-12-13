import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, Modal } from "../../components/ui";
import DesktopPetSettings from "./DesktopPetSettings";
import DesktopThemeSettings from "./DesktopThemeSettings";
import DesktopWorkbenchSettings from "./DesktopWorkbenchSettings";
import DesktopOrganizerSettings from "./DesktopOrganizerSettings";
import DesktopVirtualFolders from "./DesktopVirtualFolders";
import { screenCaptureAvailable } from "./ScreenCaptureDialog";
import VTubeStudioSettings from "./VTubeStudioSettings";
import RainmeterSettings from "./RainmeterSettings";

import {desktopPanels, type DesktopSettingsTab} from "./desktopPersonalization";

export default function DesktopSettingsDialog({ onClose, initialTab = "widgets", onTabChange }: {
  onClose: () => void; initialTab?: DesktopSettingsTab; onTabChange?: (tab: DesktopSettingsTab) => void;
}) {
  const native = screenCaptureAvailable();
  const [localTab, setLocalTab] = useState<DesktopSettingsTab>(native ? initialTab : "pet");
  const tab = native && onTabChange ? initialTab : localTab;
  return <Modal open layout="editor" title={native ? "Windows 桌面美化" : "桌面与桌宠"} onClose={onClose}>
    {native && <nav className="desktop-personalization-tabs" aria-label="桌面美化项目">
      {desktopPanels.map(([id,label]) => <Button key={id} size="sm" variant={tab===id?"primary":"secondary"}
        aria-pressed={tab===id} onClick={() => (onTabChange ?? setLocalTab)(id)}>{label}</Button>)}
    </nav>}
    {tab === "widgets" && <DesktopWorkbenchSettings />}
    {tab === "icons" && <DesktopOrganizerSettings />}
    {tab === "folders" && <DesktopVirtualFolders />}
    {tab === "theme" && <DesktopThemeSettings />}
    {tab === "pet" && <DesktopPetSettings />}
    {tab === "studio" && <VTubeStudioSettings />}
    {tab === "rainmeter" && <RainmeterSettings />}
    <Link className="desktop-workbench-link" to="/setup" onClick={onClose}>初始配置与模型</Link>
  </Modal>;
}
