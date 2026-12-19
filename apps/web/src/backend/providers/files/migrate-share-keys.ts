/**
 * Moves the 0.9.14 workspace share keys, bases and histories into each project's own
 * `<project>/.weaveforge/local/` (0.9.15). Loaded only when a project opens (`shareKeysOnOpen`),
 * so it stays out of every route's first load. Laws in test/project-local-maps.test.ts.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import {
  EXPERIMENT_SHARE_KEYS,
  isEmpty,
  localMapOf,
  moveShareFiles,
  NOTE_SHARE_KEYS,
  PAPER_SHARE_KEYS,
  SHARE_FILES,
} from "./project-local-maps";
import { paperSlot } from "./project-settings";

/** The workspace maps and how each row finds its project: "" waits for an open project, null stays. */
const MAPS: readonly { name: string; field: string; slot: (id: string, open: string) => { project: string; key: string } | null }[] = [
  { name: NOTE_SHARE_KEYS, field: "path", slot: (path) => (path.indexOf("/") > 0 ? paperSlot(path, "") : null) },
  { name: PAPER_SHARE_KEYS, field: "paperId", slot: paperSlot },
  { name: EXPERIMENT_SHARE_KEYS, field: "experimentId", slot: paperSlot },
];

/**
 * Moves each row of the workspace share-key maps into its project's map. A row already in the
 * project's map wins, so a second run changes nothing. Rows of a project whose folder is gone are
 * dropped; a bare id with no project open waits. The workspace map goes once it is empty.
 */
export async function migrateShareKeyMaps(fs: IWorkspaceFs, open: string): Promise<void> {
  for (const { name, field, slot } of MAPS) {
    const legacy = localMapOf("", name);
    const { text, rows } = await readJsonRows(fs, legacy);
    if (text === null) continue;
    const byProject = new Map<string, JsonRow[]>();
    const moved = new Set<unknown>();
    for (const row of rows) {
      const id = row[field];
      const target = typeof id === "string" ? slot(id, open) : null;
      if (!target?.project) continue;
      moved.add(id);
      byProject.set(target.project, [...(byProject.get(target.project) ?? []), { ...row, [field]: target.key }]);
    }
    for (const [project, incoming] of byProject) {
      if (!(await fs.stat(project))) continue;
      await changeJsonRows(fs, localMapOf(project, name), (have) => {
        const kept = new Set(have.map((row) => row[field]));
        return [...have, ...incoming.filter((row) => !kept.has(row[field]))];
      });
    }
    const left = await changeJsonRows(fs, legacy, (all) => all.filter((row) => !moved.has(row[field])));
    if (left.length === 0) await fs.remove(legacy);
  }
}

/**
 * Moves each share's base and history from the workspace's local folder into the project whose
 * map holds its key (run after `migrateShareKeyMaps`). A file already in the project wins; a key
 * no project holds stays. An emptied old folder goes.
 */
export async function migrateShareFiles(fs: IWorkspaceFs): Promise<void> {
  const old = [];
  for (const dir of SHARE_FILES) if (await fs.stat(dir)) old.push(dir);
  if (old.length === 0) return;
  const home = new Map<string, string>();
  for (const entry of await fs.list("")) {
    if (entry.kind !== "dir" || entry.path.startsWith(".")) continue;
    for (const name of [NOTE_SHARE_KEYS, PAPER_SHARE_KEYS, EXPERIMENT_SHARE_KEYS]) {
      for (const row of (await readJsonRows(fs, localMapOf(entry.path, name))).rows) {
        if (typeof row.shareKey === "string" && !home.has(row.shareKey)) home.set(row.shareKey, entry.path);
      }
    }
  }
  const byProject = new Map<string, string[]>();
  for (const [key, project] of home) byProject.set(project, [...(byProject.get(project) ?? []), key]);
  for (const [project, keys] of byProject) await moveShareFiles(fs, "", project, keys);
  for (const dir of old) if (await isEmpty(fs, dir)) await fs.remove(dir, { recursive: true });
}
