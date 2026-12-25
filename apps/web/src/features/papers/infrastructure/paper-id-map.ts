import type { IWorkspaceFs } from "@weaveforge/core";
import { registerSessionReset } from "@/lib/cache/parts";
import { rootOf, type RootLike } from "@/backend/providers/files/file-entity-store";

/**
 * Where the id strip pass (0.9.8) remembers which path each stamped paper id became.
 *
 * Open tabs and other per-device records still name the old id; they look it up here.
 * A file of its own, merged on every run, because the "done" marker is written only
 * when every paper dropped, and a retry no longer sees the papers an earlier run dropped.
 * Under `local/` (gitignored) so the ids never reach the user's repo.
 */
export function idMapPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/local/id-map.json`;
}

/** Where 0.9.8 wrote the map, inside the committed `.weaveforge/`; moved by `takeCommittedMap`. */
function committedIdMapPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/paper-id-map.json`;
}

/**
 * Moves the committed map to `file`. The old copy is removed only after the new one is
 * written; a failed removal leaves it, and the next read still prefers `file`.
 */
async function takeCommittedMap(fs: IWorkspaceFs, root: RootLike, file: string): Promise<string | null> {
  const old = committedIdMapPath(root);
  if (!(await fs.stat(old))) return null;
  const text = await fs.readText(old);
  await fs.mkdirp(file.slice(0, file.lastIndexOf("/")));
  await fs.writeFile(file, text);
  await fs.remove(old).catch(() => undefined);
  return text;
}

/** Old paper id to its path. A missing or unreadable file is an empty map. */
export async function readLegacyIdMap(fs: IWorkspaceFs, root: RootLike): Promise<Record<string, string>> {
  const file = idMapPath(root);
  return readIdMapFile(fs, file, () => takeCommittedMap(fs, root, file));
}

/** Adds `moved` to the saved map; a map that cannot be read is left as it is, and this throws. */
export async function recordLegacyIds(fs: IWorkspaceFs, root: RootLike, moved: Record<string, string>): Promise<void> {
  const file = idMapPath(root);
  await addToIdMapFile(fs, file, moved, () => readIdMapStrict(fs, file, () => takeCommittedMap(fs, root, file)));
}

/**
 * Reads an old-id-to-path map. A missing file asks `missing` for its text; a missing,
 * unreadable or malformed map is empty.
 */
export async function readIdMapFile(
  fs: IWorkspaceFs,
  file: string,
  missing: () => Promise<string | null> = async () => null,
): Promise<Record<string, string>> {
  try {
    return await readIdMapStrict(fs, file, missing);
  } catch {
    return {};
  }
}

/** As `readIdMapFile`, but a map that cannot be read or parsed throws instead of reading as empty. */
async function readIdMapStrict(
  fs: IWorkspaceFs,
  file: string,
  missing: () => Promise<string | null> = async () => null,
): Promise<Record<string, string>> {
  const text = (await fs.stat(file)) ? await fs.readText(file) : await missing();
  if (text === null) return {};
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object.`);
  const out: Record<string, string> = {};
  for (const [id, path] of Object.entries(parsed)) if (typeof path === "string") out[id] = path;
  return out;
}

/** Merges `moved` into the map at `file`; a map there that cannot be read is left as it is, and this throws. */
export async function addToIdMapFile(
  fs: IWorkspaceFs,
  file: string,
  moved: Record<string, string>,
  current: () => Promise<Record<string, string>> = () => readIdMapStrict(fs, file),
): Promise<void> {
  if (Object.keys(moved).length === 0) return;
  await fs.mkdirp(file.slice(0, file.lastIndexOf("/")));
  await fs.writeFile(file, `${JSON.stringify({ ...(await current()), ...moved }, null, 2)}
`);
}

let known: ReadonlyMap<string, string> = new Map();
let knownResetRegistered = false;

/** The maps of the folders opened this session, for per-device records that still hold old ids. */
export function rememberLegacyIds(map: Record<string, string>): void {
  if (!knownResetRegistered) {
    knownResetRegistered = true;
    registerSessionReset(() => {
      known = new Map();
    });
  }
  const next = new Map(known);
  for (const [id, path] of Object.entries(map)) next.set(id, path);
  known = next;
}

export function legacyPaperIds(): ReadonlyMap<string, string> {
  return known;
}
