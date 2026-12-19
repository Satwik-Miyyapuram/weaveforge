/**
 * The settings of one project (0.9.15): `<project>/.weaveforge/settings.json`, inside the project's folder, so
 * they move, sync and go to the trash with it. A new project of an old project's name starts from nothing.
 *
 * Keys in a project's settings file:
 * - `dashboard`: the dashboard layout, as saved.
 * - `graph`: the graph view state, as saved.
 * - `zoteroCollection`: the Zotero collection key.
 * - `sync.<provider>`: the non-secret sync integration fields (the token stays in the keychain).
 * - `paperFields.<field id>`: `{ name, kind, options, sortOrder }`.
 * - `citationAlerts.<paper key>`: the citation watch of a paper.
 * - `quotationTypes.<paper key>.<annotation key>`: `{ type, createdAt, updatedAt }`.
 *
 * A paper key is the paper's path inside the project (`papers/x.paper.md`), so a project rename needs no rekey,
 * or the bare id of a paper known by id (a shared paper).
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { readSettingsKey, writeSettingsKey } from "./file-settings-section";
import { isNoActiveProject } from "./active-project-folder";
import { rootOf, type RootLike } from "./file-entity-store";

export interface ProjectSettings {
  /** The value at `key` in the project's settings file; undefined when the project has no folder. */
  get(project: string, key: readonly string[]): Promise<unknown>;
  /** Writes `key` (undefined drops it). Skipped when the project has no folder, so a deleted one never comes back. */
  set(project: string, key: readonly string[], value: unknown): Promise<void>;
}

/** Reads every call from disk: a pull, an outside edit or a same-name new project is never answered from a stale copy. */
export class FileProjectSettings implements ProjectSettings {
  constructor(private readonly fs: IWorkspaceFs) {}

  async get(project: string, key: readonly string[]): Promise<unknown> {
    if (!(await this.hasFolder(project))) return undefined;
    return readSettingsKey(this.fs, project, key);
  }

  async set(project: string, key: readonly string[], value: unknown): Promise<void> {
    if (!(await this.hasFolder(project))) return;
    await writeSettingsKey(this.fs, project, key, value);
  }

  private async hasFolder(project: string): Promise<boolean> {
    if (!project || project.includes("/")) return false;
    return (await this.fs.stat(project))?.kind === "dir";
  }
}

/** Where a paper's keyed settings live: its project and its key there. */
export interface PaperSlot {
  project: string;
  key: string;
}

/**
 * A path id (`<project>/papers/x.paper.md`) lives in its own project under its path inside it; a bare id (no `/`)
 * lives in the open project. No open project: project "" (nothing is read or written).
 */
export function paperSlot(paperId: string, active: RootLike): PaperSlot {
  const slash = paperId.indexOf("/");
  if (slash > 0) return { project: paperId.slice(0, slash), key: paperId.slice(slash + 1) };
  return { project: activeOrNone(active), key: paperId };
}

/** The paper id a key of `project`'s settings stands for: a path key gets its project back. */
export function paperIdOf(project: string, key: string): string {
  return key.includes("/") ? `${project}/${key}` : key;
}

/** The open project, or "" when none is open. */
export function activeOrNone(active: RootLike): string {
  try {
    return rootOf(active);
  } catch (error) {
    if (isNoActiveProject(error)) return "";
    throw error;
  }
}
