import { useContext, useMemo, type ReactNode } from "react";
import { UNSAFE_NavigationContext, createPath, type To } from "react-router-dom";
import { showToast } from "../../components/ui/CyreneToast";
import { desktopWindowModule, openDesktopWindow } from "./desktopWindows";

// Route-aware links and imperative actions share React Router's navigator. Transfer
// cross-window pushes before either history or the component holding a draft changes.
export default function DesktopLinkRouter({ owner, sourceModule, children }: {
  owner: string | null; sourceModule: string | null; children: ReactNode;
}) {
  const context = useContext(UNSAFE_NavigationContext);
  const value = useMemo(() => {
    function handoff(to: To, state: unknown) {
      const raw = typeof to === "string" ? to : createPath(to);
      const url = new URL(raw, window.location.href);
      if (url.origin !== window.location.origin) return false;
      const route = url.pathname + url.search + url.hash;
      const destination = desktopWindowModule(route);
      if (owner ? destination === owner : !destination || destination === sourceModule) return false;
      void openDesktopWindow(route, state).catch(error => showToast("无法切换窗口：" + String(error), "error"));
      return true;
    }
    const original = context.navigator;
    const navigator: typeof original = {
      ...original,
      createHref: to => original.createHref(to),
      go: delta => original.go(delta),
      push: (to, state, options) => { if (!handoff(to, state)) original.push(to, state, options); },
      replace: (to, state, options) => { if (!handoff(to, state)) original.replace(to, state, options); },
    };
    return { ...context, navigator };
  }, [context, sourceModule, owner]);
  return <UNSAFE_NavigationContext.Provider value={value}>{children}</UNSAFE_NavigationContext.Provider>;
}
