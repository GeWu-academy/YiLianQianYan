import { getCover, getDesktopShortcutIcon, getDesktopSteamCover } from "./desktopWorkbenchApi";

type ImageResource = { url: string; cover: boolean };
type Item = { requests: number; result: Promise<ImageResource>; timer?: number };
const images = new Map<string, Item>();

/** Share the same decoded source across page turns and drag previews. */
export function acquireArtwork(scope: string, cover?: string | null, icon?: string | null, steam = false) {
  const key = JSON.stringify([scope, cover, icon, steam]);
  let item = images.get(key);
  if (!item) {
    const result = cover
      ? getCover(scope, cover).then(url => ({ url, cover: true }))
      : (steam ? getDesktopSteamCover(icon!) : getDesktopShortcutIcon(icon!)).then(bytes => ({
          url: URL.createObjectURL(new Blob([bytes], { type: new Uint8Array(bytes)[0] === 0xff ? "image/jpeg" : "image/png" })), cover: steam,
        }));
    item = { result, requests: 0 };
    images.set(key, item);
  }
  const record = item;
  clearTimeout(record.timer);
  record.requests++;
  return {
    result: record.result,
    release() {
      if (--record.requests > 0) return;
      record.timer = window.setTimeout(() => {
        images.delete(key);
        void record.result.then(image => URL.revokeObjectURL(image.url), () => {});
      }, images.size > 128 ? 0 : 8000);
    },
  };
}
