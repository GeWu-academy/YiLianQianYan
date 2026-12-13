import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AppWindow } from "lucide-react";
import type { SoftwareRegistration } from "../../api/software";

// The native host resolves the executable from an existing registration.
export default function ProgramIcon({ app, size = 42, fallback }: {
  app: SoftwareRegistration; size?: number; fallback?: ReactNode;
}) {
  const [icon, setIcon] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !navigator.userAgent.includes("Windows")) return;
    let mounted = true;
    let url: string | undefined;
    void invoke<ArrayBuffer>("desktop_registered_icon", { id: app.id }).then(bytes => {
      if (!mounted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      setIcon({ id:app.id, url });
    }).catch(() => {});
    return () => { mounted = false; if (url) URL.revokeObjectURL(url); };
  }, [app.id, app.executable]);
  if (icon?.id === app.id) return <img width={size} height={size} alt="" draggable={false} src={icon.url} />;
  return fallback ?? <AppWindow size={Math.min(size,36)} aria-hidden="true" />;
}
