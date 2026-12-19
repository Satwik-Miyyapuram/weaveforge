import { readyCore, typedCore } from "@/lib/rust-core";
import {
  LEGACY_INK_DIR,
  type IWorkspaceFs,
  type WorkspaceStat,
} from "@weaveforge/core";
import { logToApp } from "@/lib/error-report/app-log";
import { moveFolderToTrash } from "@/lib/workspace-trash";
import type { InkChunkStore, InkMigrationMarks } from "../application/parts-1";
import { sha256Hex } from "@/lib/hex";

export { BlobInkChunkStore, CopyOnReadInkChunkStore, UnavailableInkChunkStore } from "./parts-2";

// --- fs-ink-chunk-store ---
/** Runs folder work under the folder lock; the identity where there is none. */
export type InkFolderRun = <T>(fn: () => Promise<T>) => Promise<T>;

const unlocked: InkFolderRun = (fn) => fn();

/** Finds the file an ink note lives in, so its strokes can be found beside it. */
export interface InkNoteLocator {
  /** The note's `.md` path in the workspace folder, or `null` when it has none. */
  pathOf(noteId: string): Promise<string | null>;
}

/** Something the ink folder scan wants the user to see in the app log. */
export interface InkFolderReport {
  level: "info" | "warn" | "error";
  message: string;
  detail?: string;
}

export interface FolderInkNotesOptions {
  /** The folder lock; every read and write of the folder runs inside it. */
  run?: InkFolderRun;
  /** Where findings go; the app log by default. */
  report?: (entry: InkFolderReport) => void;
}

/**
 * Ink notes by their file: `notes/foo.note.md` keeps its pages in `notes/foo.note.ink/`. Strokes pair
 * with a note by file name only; the note id is resolved to a path via `weaveforge-id`. A scan also runs
 * the one-time copy out of the old `.ink/<id>/` (hash-checked; trashed only once every page is across).
 */
export class FolderInkNotes implements InkNoteLocator {
  private readonly paths = new Map<string, string>();
  private readonly reported = new Set<string>();
  /** Ids with an old `.ink/<id>/` folder at the last full scan; null before the first. */
  private legacyIds: ReadonlySet<string> | null = null;

  constructor(
    private readonly fs: () => IWorkspaceFs | null,
    private readonly options: FolderInkNotesOptions = {},
  ) {}

  async pathOf(noteId: string): Promise<string | null> {
    const fs = this.fs();
    if (!fs) return null;
    const run = this.options.run ?? unlocked;
    return run(() => this.find(fs, noteId));
  }

  /** The cached path while that file still carries the id, else a fresh scan. */
  private async find(fs: IWorkspaceFs, noteId: string): Promise<string | null> {
    const cached = this.paths.get(noteId);
    if (cached && (await idOfNote(fs, cached)) === noteId) return cached;
    this.paths.delete(noteId);
    // 0.9.8: a note file with no id is known by its path.
    if (noteId.endsWith(".md") && (await idOfNote(fs, noteId)) === noteId) {
      const own = await this.ownFolder(fs, noteId);
      if (own) this.paths.set(noteId, own);
      return own;
    }
    // A canvas board has no id: its path is its name.
    if (noteId.endsWith(".canvas")) {
      const own = (await fs.stat(noteId)) ? await this.ownFolder(fs, noteId) : null;
      if (own) this.paths.set(noteId, own);
      return own;
    }
    const named = await this.byFileName(fs, noteId);
    if (named) {
      this.paths.set(noteId, named);
      return named;
    }
    await this.scan(fs);
    return this.paths.get(noteId) ?? null;
  }

  /**
   * Copies every owed `.ink/<id>/` beside its note now, not on the first lookup miss. The workspace
   * open runs it, because the id strip waits for those copies before it drops an id.
   */
  async copyLegacyInk(): Promise<void> {
    const fs = this.fs();
    if (!fs) return;
    const run = this.options.run ?? unlocked;
    await run(() => this.scan(fs));
  }

  /**
   * Find a note by the id's first six characters, which its file name carries. Anything unclear is left
   * to the full scan.
   */
  private async byFileName(fs: IWorkspaceFs, noteId: string): Promise<string | null> {
    if (noteId.length < 6) return null;
    // Before the first scan one stat answers what the listing of `.ink/` would.
    const legacy = this.legacyIds ? this.legacyIds.has(noteId) : (await fs.stat(`${LEGACY_INK_DIR}/${noteId}`)) !== null;
    if (legacy) return null;
    const tag = `--${noteId.slice(0, 6)}`;
    const hits: string[] = [];
    await walkNotes(fs, "", async (entry, kind) => {
      if (kind === "note" && baseName(entry.path).includes(tag) && (await idOfNote(fs, entry.path)) === noteId) hits.push(entry.path);
    });
    if (hits.length !== 1) return null;
    return this.ownFolder(fs, hits[0]!);
  }

  /** `path`, unless no strokes folder can be named for it or another note beside it shares that folder. */
  private async ownFolder(fs: IWorkspaceFs, path: string): Promise<string | null> {
    let dir: string;
    try {
      dir = typedCore().inkStrokesDir(path);
    } catch {
      return null;
    }
    const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    for (const entry of await fs.list(parent)) {
      if (entry.kind !== "file" || entry.path === path || !entry.path.endsWith(".md")) continue;
      try {
        if (typedCore().inkStrokesDir(entry.path) === dir) return null;
      } catch {
        // No usable folder: it shares nothing.
      }
    }
    return path;
  }

  private async scan(fs: IWorkspaceFs): Promise<void> {
    const claims = new Map<string, string[]>();
    const unpaired: string[] = [];
    const notePaths: string[] = [];
    const paired: string[] = [];
    await walkNotes(fs, "", async (entry, kind) => {
      if (kind === "note") notePaths.push(entry.path);
      else (kind === "unpaired" ? unpaired : paired).push(entry.path);
    });
    // The walk just listed each file, so it is read without a stat, several at once: a big
    // folder is hundreds of notes, and one call at a time made the first ink page wait seconds.
    for (let at = 0; at < notePaths.length; at += SCAN_READS_AT_ONCE) {
      const batch = notePaths.slice(at, at + SCAN_READS_AT_ONCE);
      const ids = await Promise.all(batch.map((path) => idInFile(fs, path)));
      batch.forEach((path, i) => {
        const id = ids[i];
        if (id) claims.set(id, [...(claims.get(id) ?? []), path]);
      });
    }
    const notes = new Map<string, string>();
    for (const [id, paths] of claims) {
      if (paths.length === 1) {
        notes.set(id, paths[0]!);
        continue;
      }
      const twin = await this.twinNote(fs, paths);
      if (twin) {
        notes.set(id, twin);
        continue;
      }
      // A copied file keeps the id. Strokes go to neither note rather than into the wrong one's folder.
      this.report(
        "error",
        `ink: ${paths.join(" and ")} all carry weaveforge-id ${id}; their strokes stay closed until each has its own id`,
      );
    }
    const legacyIds = new Set<string>();
    if (await fs.stat(LEGACY_INK_DIR)) {
      for (const entry of await fs.list(LEGACY_INK_DIR)) if (entry.kind === "dir") legacyIds.add(baseName(entry.path));
    }
    this.legacyIds = legacyIds;
    await this.claimStrippedNotes(fs, claims, notePaths, legacyIds, notes);
    this.closeSharedFolders(notes);
    this.paths.clear();
    for (const [id, path] of notes) this.paths.set(id, path);
    for (const [id, path] of notes) {
      // Only a note with an old folder has anything to copy; one listing beats a stat per note.
      if (!legacyIds.has(id)) continue;
      try {
        await this.migrate(fs, id, path);
      } catch (err) {
        this.report("error", `ink: could not copy ${typedCore().legacyInkDir(id)} beside ${path}`, String(err));
        continue;
      }
      try {
        if (await this.trashCopied(fs, id, path)) legacyIds.delete(id);
      } catch (err) {
        this.report("warn", `ink: could not move ${typedCore().legacyInkDir(id)} to the trash`, String(err));
      }
    }
    await this.trashLeftovers(fs, legacyIds, claims, notes, [...paired, ...unpaired]);
    await this.reportStrays(fs, claims, unpaired, legacyIds);
  }

  /**
   * Trash old `.ink/<id>/` folders the copy cannot reach (no page, or unclaimed with every page found
   * elsewhere). A sub-folder, or a page found nowhere else, keeps the folder.
   */
  private async trashLeftovers(
    fs: IWorkspaceFs,
    legacyIds: Set<string>,
    claims: ReadonlyMap<string, readonly string[]>,
    notes: ReadonlyMap<string, string>,
    inkDirs: readonly string[],
  ): Promise<void> {
    let known: Set<string> | null = null;
    let trashed = false;
    for (const id of [...legacyIds]) {
      const legacy = `${LEGACY_INK_DIR}/${id}`;
      try {
        const entries = await fs.list(legacy);
        if (entries.some((entry) => entry.kind !== "file")) continue;
        const pages = entries.filter((entry) => baseName(entry.path) !== MIGRATED_MARKER);
        if (pages.length > 0) {
          if (notes.has(id) || claims.has(id)) continue;
          known ??= await hashesIn(fs, inkDirs);
          let copied = true;
          for (const page of pages) {
            if (!known.has(await sha256Hex(await fs.readFile(page.path)))) {
              copied = false;
              break;
            }
          }
          if (!copied) continue;
        }
        if (entries.length === 0) await fs.remove(legacy, { recursive: true });
        else await moveFolderToTrash(fs, legacy, Date.now());
        legacyIds.delete(id);
        trashed = true;
        this.report("info", pages.length > 0 ? `ink: every file of ${legacy} is in a strokes folder; moved ${legacy} to the trash` : `ink: ${legacy} holds no page; moved it to the trash`);
      } catch (err) {
        this.report("warn", `ink: could not move ${legacy} to the trash`, String(err));
      }
    }
    if (trashed) await removeIfEmpty(fs, LEGACY_INK_DIR);
  }

  /**
   * Notes already made id-less by the id strip, known by path in the item id map, so their old
   * `.ink/<id>/` is still copied.
   */
  private async claimStrippedNotes(
    fs: IWorkspaceFs,
    claims: ReadonlyMap<string, readonly string[]>,
    notePaths: readonly string[],
    legacyIds: ReadonlySet<string>,
    notes: Map<string, string>,
  ): Promise<void> {
    // A note with no id is claimed under its own path (idInFile), so only paths of real ids count as taken.
    const claimed = new Set([...claims].flatMap(([id, paths]) => paths.filter((path) => path !== id)));
    const known = new Set(notePaths);
    for (const mapPath of await itemIdMapFiles(fs)) {
      for (const [id, path] of Object.entries(await readIdMap(fs, mapPath))) {
        if (typeof path !== "string" || !legacyIds.has(id) || claims.has(id) || notes.has(id)) continue;
        if (!known.has(path) || claimed.has(path)) continue;
        // The note is now known by its old id alone: its own-path entry would make two ids share one folder.
        notes.delete(path);
        notes.set(id, path);
        claimed.add(path);
      }
    }
  }

  /**
   * A note and its legacy `.ink.md` twin are one note; any other set of same-id files is a copy: null.
   */
  private async twinNote(fs: IWorkspaceFs, paths: readonly string[]): Promise<string | null> {
    const notes = paths.filter((path) => !path.endsWith(LEGACY_INK_NOTE));
    if (notes.length !== 1 || paths.length !== 2) return null;
    const note = notes[0]!;
    if (await hasPages(fs, note)) return note;
    const twin = paths.find((path) => path !== note)!;
    return (await hasPages(fs, twin)) ? twin : note;
  }

  /**
   * Copy `.ink/<id>/` into the note's folder, once. Existing pages are never overwritten, so an
   * interrupted copy finishes next scan; a `.weaveforge/` record stops it ever running again.
   */
  private async migrate(fs: IWorkspaceFs, id: string, notePath: string): Promise<void> {
    const files = await legacyInkPages(fs, id);
    if (files.length === 0) return;
    const legacy = typedCore().legacyInkDir(id);
    const record = `${INK_MIGRATED_RECORDS}/${id}`;
    const target = typedCore().inkStrokesDir(notePath);
    const ours = new Set(files.map((path) => `${baseName(path)}${PART}`));
    const present = new Set<string>();
    if (await fs.stat(target)) {
      for (const entry of await fs.list(target)) {
        const name = baseName(entry.path);
        // A `.part` named after a legacy file is our own unfinished copy; only a whole
        // page counts as there. Any other `.part` is not ours to remove.
        if (ours.has(name)) await fs.remove(entry.path);
        else present.add(name);
      }
    }
    const copy = files.filter((path) => {
      const name = baseName(path);
      if (present.has(name)) return false;
      return name === MIGRATED_MARKER || readyCore().inkChunkIdOfFileName(name) !== null;
    });
    await fs.mkdirp(target);
    for (const source of copy) {
      try {
        await copyByHash(fs, source, `${target}/${baseName(source)}`);
      } catch (err) {
        // Every page copied so far is whole and checked, so it stays; the next scan carries on.
        if (present.size === 0) await removeIfEmpty(fs, target);
        throw err;
      }
      present.add(baseName(source));
    }
    await fs.mkdirp(INK_MIGRATED_RECORDS);
    await fs.writeFile(record, `${target}\n`);
    if (copy.length > 0) {
      this.report("info", `ink: copied ${copy.length} file(s) from ${legacy} to ${target}`);
    }
  }

  /**
   * Trash `.ink/<id>/` once copied and every file's bytes are beside the note (under any name).
   * True when the folder went to the trash.
   */
  private async trashCopied(fs: IWorkspaceFs, id: string, notePath: string): Promise<boolean> {
    const legacy = typedCore().legacyInkDir(id);
    // The scan listed `.ink/<id>/` already: only the record needs a look.
    if (!(await fs.stat(`${INK_MIGRATED_RECORDS}/${id}`))) return false;
    const target = typedCore().inkStrokesDir(notePath);
    const have = new Set<string>();
    if (await fs.stat(target)) {
      for (const entry of await fs.list(target)) if (entry.kind === "file") have.add(await sha256Hex(await fs.readFile(entry.path)));
    }
    for (const entry of await fs.list(legacy)) {
      if (entry.kind !== "file") return false;
      if (baseName(entry.path) === MIGRATED_MARKER) continue;
      if (!have.has(await sha256Hex(await fs.readFile(entry.path)))) return false;
    }
    await moveFolderToTrash(fs, legacy, Date.now());
    await removeIfEmpty(fs, LEGACY_INK_DIR);
    this.report("info", `ink: every file of ${legacy} is beside ${notePath}; moved ${legacy} to the trash`);
    return true;
  }

  /**
   * `x/foo.md` and a legacy `x/foo.ink.md` share `x/foo.ink/`: with both present neither gets strokes
   * until one is renamed.
   */
  private closeSharedFolders(notes: Map<string, string>): void {
    const byFolder = new Map<string, string[]>();
    for (const [id, path] of notes) {
      let dir: string;
      try {
        dir = typedCore().inkStrokesDir(path);
      } catch {
        continue; // No usable folder: its writes fail on their own.
      }
      byFolder.set(dir, [...(byFolder.get(dir) ?? []), id]);
    }
    for (const [dir, ids] of byFolder) {
      if (ids.length < 2) continue;
      const paths = ids.map((id) => notes.get(id)!);
      for (const id of ids) notes.delete(id);
      this.report(
        "error",
        `ink: ${paths.join(" and ")} both keep their pages in ${dir}; their strokes stay closed until one is renamed`,
      );
    }
  }

  private async reportStrays(
    fs: IWorkspaceFs,
    claims: ReadonlyMap<string, readonly string[]>,
    unpaired: readonly string[],
    legacyIds: ReadonlySet<string>,
  ): Promise<void> {
    for (const dir of unpaired) {
      const files = (await fs.list(dir)).filter((entry) => entry.kind === "file").map((entry) => entry.path);
      if (readyCore().inkChunkIdsInListing(files).length === 0) continue;
      this.report("warn", `ink: ${dir} holds strokes but there is no note beside it; it was left as it is`);
    }
    for (const id of legacyIds) {
      // Already copied (its note lost the id after the copy) or holding no strokes: nothing is owed.
      if (claims.has(id) || (await legacyInkPages(fs, id)).length === 0) continue;
      const dir = `${LEGACY_INK_DIR}/${id}`;
      this.report("warn", `ink: ${dir} holds strokes but no note has id ${id}; it was left as it is`);
    }
  }

  private report(level: InkFolderReport["level"], message: string, detail?: string): void {
    if (this.reported.has(message)) return;
    this.reported.add(message);
    const entry: InkFolderReport = detail === undefined ? { level, message } : { level, message, detail };
    if (this.options.report) this.options.report(entry);
    else logToApp({ ...entry, source: "ink" });
  }
}

/** How many chunk files' bytes `FsInkChunkStore` keeps between reads. */
const KEPT_CHUNKS = 64;

/**
 * Chunks beside their note: `notes/foo.note.ink/page-<n>.inkb`. A directory of pages, not one value,
 * so two devices' strokes overlap instead of fighting; nothing here removes a directory.
 * A note with no file has no strokes, and writing to it fails.
 */
export class FsInkChunkStore implements InkChunkStore, InkMigrationMarks {
  /**
   * Bytes last read per chunk file, keyed by size and time, so unchanged files reuse decoded strokes.
   */
  private readonly kept = new Map<string, { size: number; modifiedAt: string; bytes: Uint8Array }>();

  constructor(
    private readonly fs: () => IWorkspaceFs | null,
    private readonly notes: InkNoteLocator,
    private readonly run: InkFolderRun = unlocked,
  ) {}

  async read(noteId: string, chunkId: string): Promise<Uint8Array | null> {
    return this.at(noteId, () => null, async (fs, note) => {
      const path = typedCore().inkChunkPath(note, chunkId);
      const stat = await fs.stat(path);
      if (!stat) {
        this.kept.delete(path);
        return null;
      }
      const hit = this.kept.get(path);
      this.kept.delete(path);
      const bytes = hit && hit.size === stat.size && hit.modifiedAt === stat.modifiedAt ? hit.bytes : await fs.readFile(path);
      this.kept.set(path, { size: stat.size, modifiedAt: stat.modifiedAt, bytes });
      // The oldest goes first, so a long session holds only the pages lately shown.
      if (this.kept.size > KEPT_CHUNKS) this.kept.delete(this.kept.keys().next().value!);
      return bytes;
    });
  }

  async write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void> {
    return this.at(noteId, noFile(noteId), async (fs, note) => {
      const path = typedCore().inkChunkPath(note, chunkId);
      this.kept.delete(path);
      await fs.mkdirp(typedCore().inkStrokesDir(note));
      await fs.writeFile(path, bytes);
    }, true);
  }

  async remove(noteId: string, chunkId: string): Promise<void> {
    return this.at(noteId, () => undefined, async (fs, note) => {
      const path = typedCore().inkChunkPath(note, chunkId);
      this.kept.delete(path);
      if (await fs.stat(path)) await fs.remove(path);
    }, true);
  }

  async list(noteId: string): Promise<string[] | null> {
    return this.at(noteId, () => null, async (fs, note) => {
      const dir = typedCore().inkStrokesDir(note);
      if (!(await fs.stat(dir))) return [];
      const files = (await fs.list(dir)).filter((entry) => entry.kind === "file").map((entry) => entry.path);
      return readyCore().inkChunkIdsInListing(files);
    });
  }

  /**
   * The note's legacy pages are all in this folder. A non-`.inkb` marker that travels with the chunks.
   */
  async isMigrated(noteId: string): Promise<boolean> {
    return this.at(noteId, () => false, async (fs, note) => (await fs.stat(markerPath(note))) !== null);
  }

  async markMigrated(noteId: string): Promise<void> {
    return this.at(noteId, noFile(noteId), async (fs, note) => {
      await fs.mkdirp(typedCore().inkStrokesDir(note));
      await fs.writeFile(markerPath(note), "legacy bucket ink copied into this folder\n");
    }, true);
  }

  /**
   * Run `op` on the note's path under the lock; a note renamed meanwhile is looked up once more.
   */
  private async at<T>(
    noteId: string,
    missing: () => T,
    op: (fs: IWorkspaceFs, notePath: string) => Promise<T>,
    needsFolder = false,
  ): Promise<T> {
    const fs = this.fs();
    if (!fs) {
      if (needsFolder) throw new Error("ink: no workspace folder is open");
      return missing();
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const note = await this.notes.pathOf(noteId);
      if (!note) break;
      const done = await this.run(async () =>
        (await fs.stat(note)) ? { value: await op(fs, note) } : null,
      );
      if (done) return done.value;
    }
    return missing();
  }
}

const MIGRATED_MARKER = "migrated";

function markerPath(notePath: string): string {
  return `${typedCore().inkStrokesDir(notePath)}/${MIGRATED_MARKER}`;
}

function noFile(noteId: string): () => never {
  return () => {
    throw new Error(`ink: note ${noteId} has no file in the workspace folder yet`);
  };
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The `weaveforge-id` of a note file, its path when it has none (0.9.8), or `null` when it cannot be read. */
async function idOfNote(fs: IWorkspaceFs, path: string): Promise<string | null> {
  try {
    if (!(await fs.stat(path))) return null;
  } catch {
    return null;
  }
  return idInFile(fs, path);
}

/** The note's weaveforge-id; null when the file does not read or has none. */
async function idInFile(fs: IWorkspaceFs, path: string): Promise<string | null> {
  try {
    const id = typedCore().readFrontmatter(await fs.readText(path)).frontmatter["weaveforge-id"];
    return typeof id === "string" && id ? id : path;
  } catch {
    return null;
  }
}

/** Note files the first scan reads at a time. */
const SCAN_READS_AT_ONCE = 16;

/**
 * Every `*.md` under `dir` ("note") and every `*.ink/` folder with no note beside it ("unpaired",
 * entered). Paired strokes folders are visited, not entered; hidden entries are skipped.
 */
async function walkNotes(
  fs: IWorkspaceFs,
  dir: string,
  visit: (entry: WorkspaceStat, kind: "note" | "paired" | "unpaired") => Promise<void>,
): Promise<void> {
  const entries = await fs.list(dir);
  const files = new Set(entries.filter((entry) => entry.kind === "file").map((entry) => baseName(entry.path)));
  for (const entry of entries) {
    const name = baseName(entry.path);
    if (name.startsWith(".")) continue;
    if (entry.kind === "dir") {
      if (name.endsWith(INK_STROKES_SUFFIX)) {
        const stem = name.slice(0, -INK_STROKES_SUFFIX.length);
        if (files.has(`${name}.md`) || files.has(`${stem}.md`) || (stem.endsWith(CANVAS) && files.has(stem))) {
          await visit(entry, "paired");
          continue;
        }
        await visit(entry, "unpaired");
      }
      await walkNotes(fs, entry.path, visit);
    } else if (name.endsWith(".md")) {
      await visit(entry, "note");
    }
  }
}

const INK_STROKES_SUFFIX = ".ink";
const LEGACY_INK_NOTE = ".ink.md";
const CANVAS = ".canvas";

/** The old id to path map the id strip keeps, relative to its project folder ("" = the workspace root). */
const ITEM_ID_MAP = ".weaveforge/local/item-id-map.json";

/** The id map of the workspace root and of each top-level project folder. */
async function itemIdMapFiles(fs: IWorkspaceFs): Promise<string[]> {
  const files = [ITEM_ID_MAP];
  for (const entry of await fs.list("")) {
    if (entry.kind === "dir" && !baseName(entry.path).startsWith(".")) files.push(`${entry.path}/${ITEM_ID_MAP}`);
  }
  return files;
}

/** A map file's entries; none when it is absent or does not read as a JSON object. */
async function readIdMap(fs: IWorkspaceFs, path: string): Promise<Record<string, unknown>> {
  try {
    // A missing map throws from readText and lands in the catch: no stat, so each folder costs one read.
    const parsed: unknown = JSON.parse(await fs.readText(path));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Whether the strokes folder of the note at `path` holds any page. */
async function hasPages(fs: IWorkspaceFs, path: string): Promise<boolean> {
  try {
    const dir = typedCore().inkStrokesDir(path);
    if (!(await fs.stat(dir))) return false;
    const files = (await fs.list(dir)).filter((entry) => entry.kind === "file").map((entry) => entry.path);
    return readyCore().inkChunkIdsInListing(files).length > 0;
  } catch {
    return false;
  }
}
/** One empty-ish file per note id whose `.ink/<id>/` has been copied beside the note. */
const INK_MIGRATED_RECORDS = ".weaveforge/ink-migrated";

/**
 * Files of `.ink/<id>/` still awaiting the copy; empty when absent, pageless, or already copied.
 * The note must keep `id` until then.
 */
export async function legacyInkPages(fs: IWorkspaceFs, id: string): Promise<string[]> {
  if (!typedCore().isInkNoteId(id)) return [];
  if (!(await fs.stat(typedCore().legacyInkDir(id))) || (await fs.stat(`${INK_MIGRATED_RECORDS}/${id}`))) return [];
  const files = (await fs.list(typedCore().legacyInkDir(id))).filter((entry) => entry.kind === "file").map((entry) => entry.path);
  return readyCore().inkChunkIdsInListing(files).length === 0 ? [] : files;
}
const PART = ".part";

/** Writes `destination` through a `.part` file and checks it by hash, so it is either whole or absent. */
async function copyByHash(fs: IWorkspaceFs, source: string, destination: string): Promise<void> {
  const bytes = await fs.readFile(source);
  const want = await sha256Hex(bytes);
  const part = `${destination}${PART}`;
  try {
    await fs.writeFile(part, bytes);
    if ((await sha256Hex(await fs.readFile(part))) !== want) throw new Error(`${part} did not read back the same as ${source}`);
    await fs.rename(part, destination);
  } catch (err) {
    await fs.remove(part).catch(() => {});
    throw err;
  }
  if ((await sha256Hex(await fs.readFile(destination))) !== want) {
    await fs.remove(destination).catch(() => {});
    throw new Error(`${destination} did not read back the same as ${source}`);
  }
}

/** The sha256 of every file directly in `dirs`. */
async function hashesIn(fs: IWorkspaceFs, dirs: readonly string[]): Promise<Set<string>> {
  const hashes = new Set<string>();
  for (const dir of dirs) {
    for (const entry of await fs.list(dir)) if (entry.kind === "file") hashes.add(await sha256Hex(await fs.readFile(entry.path)));
  }
  return hashes;
}

async function removeIfEmpty(fs: IWorkspaceFs, dir: string): Promise<void> {
  try {
    if ((await fs.stat(dir)) && (await fs.list(dir)).length === 0) await fs.remove(dir, { recursive: true });
  } catch {
    // An empty folder left behind holds nothing.
  }
}
