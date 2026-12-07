/** A list of Overleaf project ids kept in this browser: the ones the list shows, or the pinned ones. Null means nothing chosen yet. */
export interface ProjectPicksStore {
  get(): string[] | null;
  set(ids: string[] | null): void;
}

/** Storage can be missing or blocked; then nothing is remembered. */
function localIdList(key: string): ProjectPicksStore {
  return {
    get() {
      try {
        const raw = localStorage.getItem(key);
        const ids: unknown = raw ? JSON.parse(raw) : null;
        return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : null;
      } catch {
        return null;
      }
    },
    set(ids) {
      try {
        if (ids === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(ids));
      } catch {
        // Not remembered; the choice still applies until the page closes.
      }
    },
  };
}

/** Which account projects the Overleaf tab lists. Null (nothing chosen yet) lists all. */
export const browserPicksStore = localIdList("wf.overleaf.shownProjects");

/** Which projects sit at the top of the list. */
export const browserPinsStore = localIdList("wf.overleaf.pinnedProjects");
