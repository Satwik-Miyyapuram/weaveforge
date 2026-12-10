/** Which `/mods?id=` the mod route shows, for the sidebar outside that route. */
let shown: string | null = null;
const listeners = new Set<() => void>();

export const shownModPage = {
  get: (): string | null => shown,
  set(id: string | null): void {
    if (id === shown) return;
    shown = id;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
