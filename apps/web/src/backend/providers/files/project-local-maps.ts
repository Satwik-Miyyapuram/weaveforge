/**
 * A project's share keys (0.9.15): this machine's own records of the project, kept in
 * `<project>/.weaveforge/local/<map>` so they move, copy and delete with the folder and never
 * enter git. 0.9.14 kept them in the workspace's `.weaveforge/local/`; migrate-share-keys.ts
 * moves those rows in. Laws in test/project-local-maps.test.ts.
 */
import { renameIfAbsent, type IWorkspaceFs } from "@weaveforge/core";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import type { RootLike } from "./file-entity-store";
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

/** The bring-in bases and copy history (0.9.12), one file or folder per share key. */
export const SHARE_FILES = ["share-base", "share-history"].map((name) => `${LOCAL_DIR}/${name}`);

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

export async function isEmpty(fs: IWorkspaceFs, dir: string): Promise<boolean> {
  for await (const _ of fs.walk(dir)) return false;
  return true;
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
      // The move runs once per project, so its code loads only then, not with every route.
      const { migrateShareKeyMaps, migrateShareFiles } = await import("./migrate-share-keys");
      await migrateShareKeyMaps(fs, open);
      await migrateShareFiles(fs);
    },
    "Moving share keys into project folders did not finish.",
  );
}
