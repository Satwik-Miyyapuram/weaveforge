import { getContainer } from "@/bootstrap";
import { readProjectPref, type ProjectPrefs } from "@/lib/project-prefs";

/** A list of Overleaf project ids: the ones the list shows, or the pinned ones. Null means nothing chosen yet. */
export interface ProjectPicksStore {
  get(): Promise<string[] | null>;
  set(ids: string[] | null): Promise<void>;
}

/** The browser-wide list kept before 0.9.15. */
interface BrowserIdList {
  get(): string[] | null;
  set(ids: string[] | null): void;
}

function idList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : null;
}

/** Storage can be missing or blocked; then there is nothing to seed from. */
function localIdList(key: string): BrowserIdList {
  return {
    get() {
      try {
        const raw = localStorage.getItem(key);
        return idList(raw ? JSON.parse(raw) : null);
      } catch {
        return null;
      }
    },
    set(ids) {
      try {
        if (ids === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(ids));
      } catch {
        // Nothing to clean up.
      }
    },
  };
}

/**
 * The list kept in the WeaveForge project's settings file (0.9.15). The first project to read it
 * takes the old browser-wide list, which then goes. With no project open nothing is kept.
 */
export function projectPicksStore(
  prefs: ProjectPrefs,
  projectId: string | null,
  name: "overleafShown" | "overleafPinned",
  browser: BrowserIdList,
): ProjectPicksStore {
  if (!projectId) return { get: async () => null, set: async () => {} };
  const legacy = { read: () => browser.get(), drop: () => browser.set(null) };
  return {
    get: async () => idList(await readProjectPref(prefs, projectId, name, legacy)),
    set: (ids) => prefs.set(projectId, name, ids),
  };
}

const oldShown = localIdList("wf.overleaf.shownProjects");
const oldPinned = localIdList("wf.overleaf.pinnedProjects");

/** Which account projects the Overleaf tab lists for this project. Null (nothing chosen yet) lists all. */
export function shownProjectsStore(projectId: string | null): ProjectPicksStore {
  return projectPicksStore(getContainer().settings.projectPrefs, projectId, "overleafShown", oldShown);
}

/** Which Overleaf projects sit at the top of this project's list. */
export function pinnedProjectsStore(projectId: string | null): ProjectPicksStore {
  return projectPicksStore(getContainer().settings.projectPrefs, projectId, "overleafPinned", oldPinned);
}
