/**
 * The title a received relay note shows on /shared. The relay carries no title, so
 * a note reads "Shared note" until it is opened once; the viewer then remembers its
 * first heading here, per browser. Storage can be blocked, so every access is guarded.
 */
const PREFIX = "wf.sharedNoteTitle.";

export const UNOPENED_NOTE_TITLE = "Shared note";

export function cachedNoteTitle(shareKey: string, unopened: string = UNOPENED_NOTE_TITLE): string {
  try {
    return window.localStorage.getItem(PREFIX + shareKey) ?? unopened;
  } catch {
    return unopened;
  }
}

export function rememberNoteTitle(shareKey: string, title: string): void {
  try {
    window.localStorage.setItem(PREFIX + shareKey, title);
  } catch {
    // Blocked storage only means the list keeps the generic title.
  }
}

/** Drops cached titles of notes not in `keep` (the keys currently received), so the cache does not grow. */
export function pruneNoteTitles(keep: ReadonlySet<string>): void {
  try {
    const storage = window.localStorage;
    const stale: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX) && !keep.has(key.slice(PREFIX.length))) stale.push(key);
    }
    for (const key of stale) storage.removeItem(key);
  } catch {
    // Blocked storage: nothing was cached to prune.
  }
}
