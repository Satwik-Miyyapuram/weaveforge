/**
 * A project's share keys (0.9.15): this machine's own records of the project, kept in
 * `<project>/.weaveforge/local/<map>` so they move, copy and delete with the folder and never
 * enter git. 0.9.14 kept them in the workspace's `.weaveforge/local/`; `migrateShareKeyMaps`
 * moves those rows in. Laws in test/project-local-maps.test.ts.
 */
import { renameIfAbsent, type IWorkspaceFs } from "@weaveforge/core";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import type { RootLike } from "./file-entity-store";
import { paperSlot } from "./project-settings";
import { oncePerOpen } from "./project-settings-migration";

const LOCAL_DIR = ".weaveforge/local";

export const NOTE_SHARE_KEYS = "share-keys.json";
export const PAPER_SHARE_KEYS = "paper-share-keys.json";
export const EXPERIMENT_SHARE_KEYS = "experiment-share-keys.json";

/** `project`'s own copy of the map `name`; "" is the workspace's (0.9.14) copy. */
export function localMapOf(project: string, name: string): string {
  return project ? `${project}/${LOCAL_DIR}/${name}` : `${LOCAL_DIR}/${name}`;
}

/** Where a note's row lives: its project's map under its path there. A path outside any project stays in the workspace map. */
export function noteSlot(path: string): { map: string; key: string } {
  const slash = path.indexOf("/");
  return slash > 0
    ? { map: localMapOf(path.slice(0, slash), NOTE_SHARE_KEYS), key: path.slice(slash + 1) }
    : { map: localMapOf("", NOTE_SHARE_KEYS), key: path };
}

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

/** The bring-in bases and copy history (0.9.12), one file or folder per share key. */
const SHARE_FILES = ["share-base", "share-history"].map((name) => `${LOCAL_DIR}/${name}`);

/** Moves the bases and histories of `keys` from one project's local folder to another's ("" = the workspace's). A file already there wins. */
export async function moveShareFiles(fs: IWorkspaceFs, from: string, to: string, keys: readonly string[]): Promise<void> {
  const at = (project: string, path: string) => (project ? `${project}/${path}` : path);
  for (const dir of SHARE_FILES) {
    if (!(await fs.stat(at(from, dir)))) continue;
    for (const key of keys) {
      const files = [];
      for await (const file of fs.walk(at(from, dir))) {
        const rest = file.path.slice(at(from, dir).length + 1);
        if (rest === `${key}.md` || rest.startsWith(`${key}/`)) files.push(rest);
      }
      for (const rest of files) {
        const target = at(to, `${dir}/${rest}`);
        await fs.mkdirp(target.slice(0, target.lastIndexOf("/")));
        await renameIfAbsent(fs, at(from, `${dir}/${rest}`), target);
      }
      const folder = at(from, `${dir}/${key}`);
      if ((await fs.stat(folder))?.kind === "dir" && (await isEmpty(fs, folder))) await fs.remove(folder, { recursive: true });
    }
  }
}

async function isEmpty(fs: IWorkspaceFs, dir: string): Promise<boolean> {
  for await (const _ of fs.walk(dir)) return false;
  return true;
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

/** Moves the rows of a moved note or folder from one map to another (or within one), keyed by path. */
export async function moveRows(fs: IWorkspaceFs, from: { map: string; key: string }, to: { map: string; key: string }): Promise<JsonRow[]> {
  const moved = (path: unknown) => typeof path === "string" && (path === from.key || path.startsWith(`${from.key}/`));
  const rekey = (row: JsonRow): JsonRow => ({ ...row, path: to.key + (row.path as string).slice(from.key.length) });
  const { rows } = await readJsonRows(fs, from.map);
  if (!rows.some((row) => moved(row.path))) return [];
  if (from.map === to.map) {
    await changeJsonRows(fs, from.map, (all) => all.map((row) => (moved(row.path) ? rekey(row) : row)));
    return [];
  }
  const taken = rows.filter((row) => moved(row.path)).map(rekey);
  await changeJsonRows(fs, to.map, (all) => [...all.filter((row) => !taken.some((t) => t.path === row.path)), ...taken]);
  await changeJsonRows(fs, from.map, (all) => all.filter((row) => !moved(row.path)));
  return taken;
}

/** Moves the old workspace share maps and files in, once per open project; awaited before any share key is read. */
export function shareKeysOnOpen(fs: IWorkspaceFs, active: RootLike): () => Promise<void> {
  return oncePerOpen(
    active,
    async (open) => {
      await migrateShareKeyMaps(fs, open);
      await migrateShareFiles(fs);
    },
    "Moving share keys into project folders did not finish.",
  );
}
