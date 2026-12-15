/**
 * A list that features and mods add entries to at run time.
 *
 * `register` returns the disposer that takes the entry out again, so whoever
 * adds an entry also owns its removal (a module turned off, a mod unloaded).
 * Ids are unique: a second entry under a taken id throws instead of silently
 * shadowing the first. `list` keeps one array per change, so it can feed
 * `useSyncExternalStore` directly.
 */
export interface Registry<T extends { id: string }> {
  register(entry: T): () => void;
  list(): readonly T[];
  subscribe(listener: () => void): () => void;
}

export function createRegistry<T extends { id: string }>(): Registry<T> {
  let entries: readonly T[] = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    register(entry) {
      if (entries.some((e) => e.id === entry.id)) throw new Error(`"${entry.id}" is already registered`);
      entries = [...entries, entry];
      emit();
      return () => {
        if (!entries.includes(entry)) return;
        entries = entries.filter((e) => e !== entry);
        emit();
      };
    },
    list: () => entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
