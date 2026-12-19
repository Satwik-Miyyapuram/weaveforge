import { renameIfAbsent, type IWorkspaceFs } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { logToApp } from "@/lib/error-report/app-log";
import { addToIdMapFile, readIdMapFile, readLegacyIdMap } from "@/features/papers/infrastructure/paper-id-map";
import { isConflictCopy, removeIdLine } from "@/features/papers/infrastructure/paper-id-strip";
import { rootOf, writeIfUnchanged, type EntityKind, type RootLike } from "./file-entity-store";
import { conflictBasePath } from "./conflict-path";
import { frontmatterString, setFrontmatterKeys } from "./member-frontmatter";
import { rememberItemIds } from "./legacy-item-ids";
import { markerPath as paperStripMarkerPath } from "@/features/papers/infrastructure/paper-id-strip";
import { moveToTrash } from "@/lib/workspace-trash";

export { legacyItemIds, rememberItemIds } from "./legacy-item-ids";

/**
 * One-time pass (0.9.9): every non-paper item file stamped with `weaveforge-id` (notes, log
 * entries, reading lists, report sections, milestones, experiments) becomes id-less, and is
 * known by its path from then on. Papers have their own pass (paper-id-strip), which runs first.
 *
 * 1. Each stamped id is saved in the per-device map (old id to path) before its line is dropped,
 *    so a crash between the two leaves a mapped, still stamped file that the next open finishes.
 * 2. References in the item files (`parent`, `links`, `dependencies`) that name an old id of an
 *    item or paper that is now id-less are rewritten to its path.
 *
 * An old `.ink.md` twin of a `.note.md` (same id, same text, no strokes of its own) goes to trash
 * and the note is stripped. Skipped, never changed: conflict copies, unreadable files, other files with the same id, and
 * notes whose legacy `.ink/<id>/` is not copied beside them yet (it is found by the id). The
 * marker `.weaveforge/item-id-strip.json` is written only when nothing failed or waits, so such
 * a run is retried on the next open.
 */

/** Where the pass records that it finished. */
export function itemStripMarkerPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/item-id-strip.json`;
}

/** Old item id to its path. Under `local/` (gitignored) so the ids never reach the user's repo. */
export function itemIdMapPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/local/item-id-map.json`;
}

export function readItemIdMap(fs: IWorkspaceFs, root: RootLike): Promise<Record<string, string>> {
  return readIdMapFile(fs, itemIdMapPath(root));
}

export interface ItemIdStripOptions {
  fs: IWorkspaceFs;
  root: RootLike;
  /** True while the note `id` still has a legacy ink folder to copy; such a note keeps its id. */
  inkUncopied: (id: string) => Promise<boolean>;
}

export interface ItemIdStripResult {
  status: "done" | "already-done" | "incomplete";
  stripped: number;
  /** Files left stamped because they share an id, or could not be read. */
  skipped: string[];
  /** Notes left stamped until their legacy ink is copied. */
  deferred: string[];
}

const ENTITY_KINDS: EntityKind[] = ["log_entry", "experiment", "report_section", "reading_list"];

/** The reference keys rewritten from old ids to paths. */
const REF_KEYS = ["parent", "links", "dependencies"];

interface Scanned {
  path: string;
  text: string;
  id: string | null;
}

export async function stripItemIds(options: ItemIdStripOptions): Promise<ItemIdStripResult> {
  const { fs, inkUncopied } = options;
  const root = rootOf(options.root);
  const result: ItemIdStripResult = { status: "done", stripped: 0, skipped: [], deferred: [] };
  if ((await markerVersion(fs, root)) >= MARKER_VERSION) return { ...result, status: "already-done" };

  const files = await scan(fs, root, result.skipped);
  const byId = new Map<string, Scanned[]>();
  for (const f of files) if (f.id) byId.set(f.id, [...(byId.get(f.id) ?? []), f]);

  const targets: Scanned[] = [];
  const stamped = new Set<string>();
  const trashed = new Set<string>();
  for (const [id, copies] of byId) {
    const keeper = copies.length > 1 ? await trashInkTwins(fs, copies) : null;
    if (keeper) {
      targets.push(keeper);
      for (const f of copies) if (f !== keeper) trashed.add(f.path);
    } else if (copies.length > 1) {
      result.skipped.push(...copies.map((f) => f.path));
      stamped.add(id);
    } else if (await inkUncopied(id)) {
      result.deferred.push(copies[0]!.path);
      stamped.add(id);
    } else {
      targets.push(copies[0]!);
    }
  }

  let failed = 0;
  const unstripped: string[] = [];
  await addToIdMapFile(fs, itemIdMapPath(root), Object.fromEntries(targets.map((f) => [f.id!, f.path])));
  for (const f of targets) {
    const next = removeIdLine(f.text);
    try {
      if (next === null) throw new Error(`${f.path}: no id line to drop.`);
      await writeIfUnchanged(fs, f.path, next, f.text);
      result.stripped += 1;
    } catch (error) {
      failed += 1;
      unstripped.push(f.id!);
      stamped.add(f.id!);
      report(`Could not drop the id of ${f.path}.`, error);
    }
  }

  // A file still stamped is found by its id: its map entry would send the id to a path no row is keyed by.
  if (unstripped.length > 0) {
    const map = await readItemIdMap(fs, root);
    for (const id of unstripped) delete map[id];
    await fs.writeFile(itemIdMapPath(root), `${JSON.stringify(map, null, 2)}\n`);
  }

  // Only ids whose file is now id-less: a still stamped item is still found by its id.
  const moved = new Map(Object.entries({ ...(await readLegacyIdMap(fs, root)), ...(await readItemIdMap(fs, root)) }));
  for (const id of stamped) moved.delete(id);
  for (const f of files) {
    if (trashed.has(f.path)) continue;
    try {
      const text = await fs.readText(f.path);
      const next = rewriteRefs(text, moved);
      if (next !== text) await writeIfUnchanged(fs, f.path, next, text);
    } catch (error) {
      failed += 1;
      report(`Could not rewrite the references in ${f.path}.`, error);
    }
  }

  // Paper ids in `links`/`parent` are rewritten only once the paper pass has finished: until then run again.
  const papersDone = (await fs.stat(paperStripMarkerPath(root))) !== null;
  if (failed > 0 || result.deferred.length > 0 || !papersDone) return { ...result, status: "incomplete" };
  const marker = itemStripMarkerPath(root);
  await fs.mkdirp(marker.slice(0, marker.lastIndexOf("/")));
  await fs.writeFile(marker, `${JSON.stringify({ version: MARKER_VERSION, stripped: result.stripped, at: new Date().toISOString() })}\n`);
  return result;
}

/** 2: a run that also settles `.ink.md` twins, so a folder done at 1 runs once more. */
const MARKER_VERSION = 2;

/** The marker's version; 0 when there is none, 1 for one written before versions counted. */
async function markerVersion(fs: IWorkspaceFs, root: string): Promise<number> {
  const marker = itemStripMarkerPath(root);
  if (!(await fs.stat(marker))) return 0;
  try {
    const version = (JSON.parse(await fs.readText(marker)) as { version?: unknown }).version;
    return typeof version === "number" ? version : 1;
  } catch {
    return 1;
  }
}

/**
 * One `.note.md` and old `.ink.md` twins with its id (an old mirror's copy, which the note list
 * already hides): each twin that holds the note's text and no strokes of its own goes to trash,
 * and the note is returned to strip. Null, with nothing changed, when any twin holds more.
 */
async function trashInkTwins(fs: IWorkspaceFs, copies: readonly Scanned[]): Promise<Scanned | null> {
  const notes = copies.filter((f) => !f.path.endsWith(".ink.md"));
  const note = notes.length === 1 && notes[0]!.path.endsWith(".note.md") ? notes[0]! : null;
  if (!note) return null;
  const twins = copies.filter((f) => f !== note);
  for (const twin of twins) {
    if (textLines(twin.text) !== textLines(note.text)) return null;
    // A twin `x.ink.md` keeps its strokes in `x.ink`, not in the note's `x.note.ink`.
    const strokes = twin.path.slice(0, -".md".length);
    if ((await fs.stat(strokes)) && (await fs.list(strokes)).some((e) => e.path.endsWith(".inkb"))) return null;
  }
  for (const twin of twins) await moveToTrash(fs, twin.path, Date.now());
  return note;
}

/** A note's text without its frontmatter, ink header, page markers or blank lines. */
function textLines(text: string): string {
  const core = readyCore();
  const body = core.readFrontmatter(text).body;
  const plain = core.isInkNoteBody(body) ? core.readInkNoteBody(body).text : body;
  return plain
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "" && !/^<!-- page \d+ -->$/.test(line))
    .join("\n");
}

/** The item files of the project, minus conflict copies and papers; unreadable files go to `skipped`. */
async function scan(fs: IWorkspaceFs, root: string, skipped: string[]): Promise<Scanned[]> {
  const core = readyCore();
  const dirs = new Set([root ? `${root}/notes` : "notes", root ? `${root}/plan` : "plan"]);
  for (const kind of ENTITY_KINDS) dirs.add(core.entityDir(kind, root));
  const out: Scanned[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!(await fs.stat(dir))) continue;
    for await (const entry of fs.walk(dir)) {
      const path = entry.path;
      if (seen.has(path) || !path.endsWith(".md") || path.endsWith(".paper.md")) continue;
      seen.add(path);
      if (conflictBasePath(path) !== null) continue;
      let text: string;
      try {
        text = await fs.readText(path);
      } catch {
        skipped.push(path);
        continue;
      }
      if (isConflictCopy(text) || frontmatterString(text, "weaveforge-type") === "paper") continue;
      out.push({ path, text, id: frontmatterString(text, "weaveforge-id") });
    }
  }
  return out;
}

/** `text` with every old id under the reference keys replaced by its path. */
function rewriteRefs(text: string, moved: ReadonlyMap<string, string>): string {
  const changes: Record<string, unknown> = {};
  for (const key of REF_KEYS) {
    const value = frontmatterValue(text, key);
    if (value === undefined) continue;
    const next = replaceIds(value, moved);
    if (JSON.stringify(next) !== JSON.stringify(value)) changes[key] = next;
  }
  return Object.keys(changes).length === 0 ? text : setFrontmatterKeys(text, changes);
}

/** A key's value: its JSON, or its plain text; undefined when missing. */
function frontmatterValue(text: string, key: string): unknown {
  const close = text.startsWith("---") ? text.indexOf("\n---", 3) : -1;
  if (close < 0) return undefined;
  const line = new RegExp(`^${key}:[ \\t]*(.*?)\\r?$`, "m").exec(text.slice(0, close));
  if (!line) return undefined;
  try {
    return JSON.parse(line[1]!);
  } catch {
    return frontmatterString(text, key) ?? undefined;
  }
}

/**
 * Replaces strings equal to an old id. A string that holds JSON (a milestone dependency is a
 * JSON-encoded `{kind, refId}`) is replaced inside and encoded again.
 */
function replaceIds(value: unknown, moved: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") {
    const path = moved.get(value);
    if (path !== undefined) return path;
    if (!/^[[{]/.test(value)) return value;
    try {
      const inner: unknown = JSON.parse(value);
      const next = replaceIds(inner, moved);
      return JSON.stringify(next) === JSON.stringify(inner) ? value : JSON.stringify(next);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map((v) => replaceIds(v, moved));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceIds(v, moved)]));
  }
  return value;
}

function report(message: string, error: unknown): void {
  logToApp({
    level: "warn",
    source: "items",
    message,
    detail: error instanceof Error ? error.message : String(error),
  });
}

export interface ItemIdGateOptions {
  inkUncopied: ItemIdStripOptions["inkUncopied"];
  /** Runs first, once per folder: the paper pass, so the reference rewrite knows the paper ids. */
  before?: () => Promise<void>;
}

/**
 * `fs` with every call held until the pass has run once for the folder `root` names at that
 * moment. A failed pass is logged and the folder opens as it is.
 */
export function gateUntilItemIdsStripped(fs: IWorkspaceFs, root: RootLike, options: ItemIdGateOptions): IWorkspaceFs {
  const runs = new Map<string, Promise<void>>();
  const ready = (): Promise<void> => {
    const at = rootOf(root);
    let run = runs.get(at);
    if (!run) {
      // Pinned, as the paper pass is: a folder switch mid-pass cannot split it between two folders.
      const pinned = (fs as { pin?: () => IWorkspaceFs }).pin?.() ?? fs;
      run = (async () => {
        try {
          await options.before?.();
          await stripItemIds({ fs: pinned, root: at, inkUncopied: options.inkUncopied });
          rememberItemIds(await readItemIdMap(pinned, at));
        } catch (error) {
          report("Item id strip did not run.", error);
        }
      })();
      runs.set(at, run);
    }
    return run;
  };
  return {
    readFile: async (path) => (await ready(), fs.readFile(path)),
    readText: async (path) => (await ready(), fs.readText(path)),
    writeFile: async (path, data) => (await ready(), fs.writeFile(path, data)),
    // Read at call time, as clear-screens-on-write does: an adapter may offer it only once a folder is open.
    get writeTextIf() {
      const write = fs.writeTextIf?.bind(fs);
      return write && (async (path: string, text: string, expected: string | null) => (await ready(), write(path, text, expected)));
    },
    remove: async (path, removeOptions) => (await ready(), fs.remove(path, removeOptions)),
    mkdirp: async (path) => (await ready(), fs.mkdirp(path)),
    list: async (path) => (await ready(), fs.list(path)),
    stat: async (path) => (await ready(), fs.stat(path)),
    rename: async (from, to) => (await ready(), fs.rename(from, to)),
    renameNew: async (from, to) => (await ready(), renameIfAbsent(fs, from, to)),
    walk: async function* (path) {
      await ready();
      yield* fs.walk(path);
    },
  };
}
