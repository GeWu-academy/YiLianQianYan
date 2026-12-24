import {DesktopDayTab} from "../../features/today/DayGreeting";
import { useRef } from "react";
import { Clock3 } from "lucide-react";
import { Button } from "../../components/ui";
import DesktopWorkbench from "./DesktopWorkbench";
import SoftwareDesktopPreview from "./SoftwareDesktopPreview";
import { useDesktopShortcuts } from "./useDesktopShortcuts";
import { useDesktopRegions } from "./useDesktopRegions";
import { AgendaSaved, useWorkbenchSnapshot } from "./useWorkbenchSnapshot";

export default function DesktopWidget() {
  const { snapshot, windowState, accept, acceptAgenda, refresh, error } = useWorkbenchSnapshot();
  const { shortcuts, shortcutError, loadShortcuts } = useDesktopShortcuts(!!windowState?.visible);
  const surface = useRef<HTMLDivElement>(null);
  useDesktopRegions(surface, !!windowState?.visible);
  return (
    <div className="dw-desktop-surface" ref={surface}>
      {windowState?.visible && <DesktopDayTab/>}
      {snapshot && windowState && <SoftwareDesktopPreview key={`preview:${snapshot.scope}`} scope={snapshot.scope} visible={windowState.visible}/>}
      {snapshot && windowState ? (
        <AgendaSaved.Provider value={acceptAgenda}>
          <DesktopWorkbench
            key={snapshot.scope}
            snapshot={{ ...snapshot, catalog: { ...snapshot.catalog, shortcuts } }}
            loadShortcuts={loadShortcuts}
            shortcutError={shortcutError}
            visible={windowState.visible}
            monitorId={windowState.monitor_id}
            monitors={windowState.monitors}
            transportError={error}
            accept={accept}
            refresh={refresh}
          />
        </AgendaSaved.Provider>
      ) : (
        <main className="dw-bootstrap" data-desktop-region="">
          <Clock3 size={16} />
          <p role={error ? "alert" : "status"}>{error || "正在读取桌面卡片…"}</p>
          {error && (
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              重新读取
            </Button>
          )}
        </main>
      )}
    </div>
  );
}
