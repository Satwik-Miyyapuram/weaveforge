/**
 * Small per-project UI choices (0.9.15): the cite format and the Overleaf projects shown or pinned.
 * They live in the project's `.weaveforge/settings.json`, so they go with the folder.
 * Laws in test/project-prefs.test.ts.
 */

export type ProjectPrefName = "citeFormat" | "overleafShown" | "overleafPinned";

export interface ProjectPrefs {
  get(projectId: string, name: ProjectPrefName): Promise<unknown>;
  /** `undefined` or `null` drops the choice. */
  set(projectId: string, name: ProjectPrefName, value: unknown): Promise<void>;
}

/** A store that keeps nothing (tests, and a backend with no project files). */
export const noProjectPrefs: ProjectPrefs = { get: async () => undefined, set: async () => {} };

/** The browser key a choice used before 0.9.15: `read` gives null when it has none. */
export interface LegacyPref {
  read(): unknown;
  /** Called after the value is in the project's file. */
  drop(): void;
}

/** The project's choice; a project with none takes the old browser value once and keeps it. */
export async function readProjectPref(
  prefs: ProjectPrefs,
  projectId: string,
  name: ProjectPrefName,
  legacy?: LegacyPref,
): Promise<unknown> {
  const own = await prefs.get(projectId, name);
  if (own !== undefined || !legacy) return own;
  const old = legacy.read();
  if (old === null || old === undefined) return undefined;
  await prefs.set(projectId, name, old);
  legacy.drop();
  return old;
}
