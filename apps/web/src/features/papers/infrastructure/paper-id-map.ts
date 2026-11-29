import type { IWorkspaceFs } from "@weaveforge/core";
import { rootOf, type RootLike } from "@/backend/providers/files/file-entity-store";

/**
 * Where the id strip pass (0.9.8) remembers which path each stamped paper id became.
 *
 * Open tabs and other per-device records still name the old id; they look it up here.
 * A file of its own, merged on every run, because the "done" marker is written only
 * when every paper dropped, and a retry no longer sees the papers an earlier run dropped.
 */
export function idMapPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/paper-id-map.json`;
}

/** Old paper id to its path. A missing or unreadable file is an empty map. */
export async function readLegacyIdMap(fs: IWorkspaceFs, root: RootLike): Promise<Record<string, string>> {
  const file = idMapPath(root);
  try {
    if (!(await fs.stat(file))) return {};
    const parsed: unknown = JSON.parse(await fs.readText(file));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [id, path] of Object.entries(parsed)) if (typeof path === "string") out[id] = path;
    return out;
  } catch {
    return {};
  }
}

/** Adds `moved` to the saved map. */
export async function recordLegacyIds(fs: IWorkspaceFs, root: RootLike, moved: Record<string, string>): Promise<void> {
  if (Object.keys(moved).length === 0) return;
  const file = idMapPath(root);
  await fs.mkdirp(file.slice(0, file.lastIndexOf("/")));
  await fs.writeFile(file, `${JSON.stringify({ ...(await readLegacyIdMap(fs, root)), ...moved }, null, 2)}\n`);
}

let known: ReadonlyMap<string, string> = new Map();

/** The maps of the folders opened this session, for per-device records that still hold old ids. */
export function rememberLegacyIds(map: Record<string, string>): void {
  const next = new Map(known);
  for (const [id, path] of Object.entries(map)) next.set(id, path);
  known = next;
}

export function legacyPaperIds(): ReadonlyMap<string, string> {
  return known;
}
