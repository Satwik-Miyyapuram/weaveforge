/**
 * Moves the per-project keys of a 0.9.14 workspace settings file into each project's own settings file (0.9.15).
 * Laws in test/project-settings-migration.test.ts.
 *
 * - `dashboard.<p>`, `graph.<p>`, `integrations.zoteroCollection.<p>`, `integrations.sync.<p>` go to project `p`.
 * - `paperFields.<id>` goes to its `projectId`'s file, without the `projectId`.
 * - `citationAlerts.<paper id>` and `quotationTypes.<paper id>` go where `paperSlot` puts the paper: a path id to
 *   its own project under its path there, a bare id to the open project. With no project open, bare ids wait.
 *
 * A value already in a project's file wins, so a second run, or a run after a crash, changes nothing. Keys of a
 * project whose folder is gone are dropped (project settings never make a folder). Each key leaves the workspace
 * file only after its values are written.
 */
import { logToApp } from "@/lib/error-report/app-log";
import type { RootLike } from "./file-entity-store";
import type { SettingsSection } from "./file-tag-repo";
import { activeOrNone, paperSlot, type ProjectSettings } from "./project-settings";

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Workspace keys holding one value per project, and the key each value takes in the project's file. */
const PER_PROJECT: readonly { from: readonly string[]; to: string }[] = [
  { from: ["dashboard"], to: "dashboard" },
  { from: ["graph"], to: "graph" },
  { from: ["integrations", "zoteroCollection"], to: "zoteroCollection" },
  { from: ["integrations", "sync"], to: "sync" },
];

/** Workspace keys holding one row per paper id. */
const PER_PAPER = ["citationAlerts", "quotationTypes"] as const;

/** Writes `value` at `key` of `project` unless the project's file already has one there. */
async function moveIn(projects: ProjectSettings, project: string, key: readonly string[], value: unknown): Promise<void> {
  if ((await projects.get(project, key)) === undefined) await projects.set(project, key, value);
}

export async function migrateProjectSettings(workspace: SettingsSection, projects: ProjectSettings, active: string): Promise<void> {
  await workspace.loaded?.();
  for (const { from, to } of PER_PROJECT) {
    const byProject = workspace.get(from);
    if (!isObject(byProject)) continue;
    for (const [project, value] of Object.entries(byProject)) await moveIn(projects, project, [to], value);
    await workspace.set(from, undefined);
  }
  const integrations = workspace.get(["integrations"]);
  if (isObject(integrations) && Object.keys(integrations).length === 0) await workspace.set(["integrations"], undefined);

  const defs = workspace.get(["paperFields"]);
  if (isObject(defs)) {
    for (const [id, def] of Object.entries(defs)) {
      if (!isObject(def)) continue;
      const { projectId, ...rest } = def;
      if (typeof projectId === "string") await moveIn(projects, projectId, ["paperFields", id], rest);
    }
    await workspace.set(["paperFields"], undefined);
  }

  for (const section of PER_PAPER) {
    const rows = workspace.get([section]);
    if (!isObject(rows)) continue;
    const waiting: Record<string, unknown> = {};
    for (const [paperId, row] of Object.entries(rows)) {
      const { project, key } = paperSlot(paperId, active);
      if (project) await moveIn(projects, project, [section, key], row);
      else waiting[paperId] = row;
    }
    await workspace.set([section], Object.keys(waiting).length > 0 ? waiting : undefined);
  }
}

/**
 * `run`, once per open project ("" when none is open), awaited before each use. A failed run is
 * logged with `message` and retried on the next call; the caller stays usable.
 */
export function oncePerOpen(active: RootLike, run: (open: string) => Promise<void>, message: string): () => Promise<void> {
  const runs = new Map<string, Promise<void>>();
  return () => {
    const open = activeOrNone(active);
    let started = runs.get(open);
    if (!started) {
      started = run(open).catch((error: unknown) => {
        runs.delete(open);
        logToApp({ level: "warn", source: "settings", message, detail: error instanceof Error ? error.message : String(error) });
      });
      runs.set(open, started);
    }
    return started;
  };
}

/**
 * `projects`, migrated once per open project before its first read or write, so no repository (nor the paper id
 * strip) reads a project's file before the old workspace keys are in it. `alsoOnOpen` (another move into the
 * project folder) is awaited there too, so it runs when a project opens, not on its own first use.
 */
export function migratedOnOpen(
  projects: ProjectSettings,
  workspace: SettingsSection,
  active: RootLike,
  alsoOnOpen?: () => Promise<void>,
): ProjectSettings {
  const settingsReady = oncePerOpen(
    active,
    (open) => migrateProjectSettings(workspace, projects, open),
    "Moving project settings into project folders did not finish.",
  );
  const ready = async () => {
    await settingsReady();
    await alsoOnOpen?.();
  };
  return {
    get: async (project, key) => {
      await ready();
      return projects.get(project, key);
    },
    set: async (project, key, value) => {
      await ready();
      return projects.set(project, key, value);
    },
  };
}
