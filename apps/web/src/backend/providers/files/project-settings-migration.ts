/**
 * Gates that run a one-time move into the project folder (0.9.15) before a project's first use.
 * Laws in test/project-settings-migration.test.ts.
 */
import { logToApp } from "@/lib/error-report/app-log";
import type { RootLike } from "./file-entity-store";
import type { SettingsSection } from "./file-tag-repo";
import { activeOrNone, type ProjectSettings } from "./project-settings";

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
    async (open) => (await import("./migrate-project-settings")).migrateProjectSettings(workspace, projects, open),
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
