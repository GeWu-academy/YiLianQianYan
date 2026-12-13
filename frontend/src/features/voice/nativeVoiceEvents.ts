export async function emitNative(target: string, event: string, payload?: unknown) {
  const { emitTo } = await import("@tauri-apps/api/event");
  return emitTo(target, event, payload);
}

export async function listenNative<T>(event: string, handler: (event: { payload: T }) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, handler);
}
