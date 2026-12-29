import type { Disposer, ModEventName } from "@weaveforge/mod-api";

type Handler = (payload: unknown) => void;

const listeners = new Map<ModEventName, Set<Handler>>();

/** Subscribe to a workspace lifecycle event; returns a disposer. */
export function onModEvent(event: ModEventName, handler: Handler): Disposer {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
    if (set && set.size === 0) listeners.delete(event);
  };
}

/** Emit a workspace lifecycle event to subscribed mods. Errors in one listener never break others. */
export function emitModEvent(event: ModEventName, payload?: unknown): void {
  const set = listeners.get(event);
  if (!set || set.size === 0) return;
  for (const handler of [...set]) {
    try {
      handler(payload);
    } catch {
      // Mod listeners are already wrapped in `guard()` inside `createModApi`.
    }
  }
}
