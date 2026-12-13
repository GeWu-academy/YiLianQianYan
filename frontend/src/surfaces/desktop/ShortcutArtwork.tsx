import { useEffect, useState } from "react";
import { AppWindow, FolderOpen, Gamepad2 } from "lucide-react";
import type { Card, Snapshot } from "./desktopWorkbenchApi";
import { acquireArtwork } from "./shortcutArtworkCache";

export default function ShortcutArtwork({ card, snapshot }: { card: Card; snapshot: Snapshot }) {
  const cover = card.cover_id && snapshot.catalog.covers.some(item => item.id === card.cover_id) ? card.cover_id : undefined;
  const icon = card.kind === "folder" ? undefined : card.resource_id ?? undefined;
  const [art, setArt] = useState<{ key: string; url: string; cover: boolean }>();
  const [failedCover, setFailedCover] = useState<string>();
  const [failedSteam, setFailedSteam] = useState<string>();
  const [failedIcon, setFailedIcon] = useState<string>();
  const key = JSON.stringify([snapshot.scope, cover, icon, card.kind]);
  const useCover = failedCover === key ? undefined : cover;
  const steam = card.kind === "game" && !useCover && failedSteam !== key;
  const source = key + (useCover ? ":cover" : steam ? ":steam" : ":icon");
  useEffect(() => {
    if (!useCover && !icon) return;
    let active = true;
    const image = acquireArtwork(snapshot.scope, useCover, icon, steam);
    void image.result.then(result => {
      if (active) setArt({ ...result, key: source });
    }, () => {
      if (!active) return;
      if (useCover) setFailedCover(key);
      else if (steam) setFailedSteam(key);
    });
    return () => {
      active = false;
      image.release();
    };
  }, [key, source, useCover, steam, icon, snapshot.scope]);
  if (art?.key === source && failedIcon !== art.url)
    return <img className={art.cover ? "dw-game-cover" : "dw-shortcut-icon"} src={art.url} alt="" draggable={false}
      onError={()=>useCover ? setFailedCover(key) : steam ? setFailedSteam(key) : setFailedIcon(art.url)}/>;
  if (card.kind === "folder") return <FolderOpen className="dw-shortcut-icon" />;
  return card.kind === "game" ? <Gamepad2 className="dw-shortcut-icon" /> : <AppWindow className="dw-shortcut-icon" />;
}
