import { readyCore, typedCore } from "@/lib/rust-core";
import {
  BlobNotFoundError,
  LEGACY_INK_DIR,
  type IBlobFetcher,
  type ICurrentUserProvider,
  type IWorkspaceFs,
  type WorkspaceStat,
} from "@weaveforge/core";
import { logToApp } from "@/lib/error-report/app-log";
import {
  InkNoFolderError,
  type InkChunkStore,
  type InkMigrationMarks,
} from "../application/parts-1";

// --- blob-ink-chunk-store ---
/**
 * Chunks in the encrypted blob bucket the vault's assets already use.
 *
 * The key (bucket, content type and `<userId>/<noteId>/ink/<ulid>.inkb` layout)
 * is built by Rust, so the row the bucket's policy keys on is the same one every
 * other vault asset uses. The bucket cannot be listed from here, so `list`
 * answers `null` and the note's declared order is the whole truth; a chunk this
 * store holds that no note names is unreachable, which is the trade the plan
 * accepts for the cloud path.
 */
export class BlobInkChunkStore implements InkChunkStore {
  constructor(
    private readonly blobs: IBlobFetcher,
    private readonly session: ICurrentUserProvider,
  ) {}

  private async path(noteId: string, chunkId: string): Promise<string> {
    // Ids are checked before the user: the key builder checks the note id,
    // then the chunk id, whatever user it is given.
    readyCore().inkChunkBlobKey("-", noteId, chunkId);
    const userId = await this.session.requireUserId();
    return readyCore().inkChunkBlobKey(userId, noteId, chunkId);
  }

  async read(noteId: string, chunkId: string): Promise<Uint8Array | null> {
    try {
      return await this.blobs.fetchBytes(
        readyCore().inkChunkBlobSpec().bucket,
        await this.path(noteId, chunkId),
      );
    } catch (err) {
      // Only "not there" is an empty page. A read that failed (offline, a
      // server error, a bad decrypt) is thrown, so the page is not mistaken
      // for an empty one and saved over.
      if (err instanceof BlobNotFoundError) return null;
      throw err;
    }
  }

  async write(
    noteId: string,
    chunkId: string,
    bytes: Uint8Array,
  ): Promise<void> {
    const { bucket, contentType } = readyCore().inkChunkBlobSpec();
    const blob = new Blob([bytes as BlobPart], { type: contentType });
    await this.blobs.upload(
      bucket,
      await this.path(noteId, chunkId),
      blob,
      contentType,
    );
  }

  async remove(noteId: string, chunkId: string): Promise<void> {
    await this.blobs.remove(
      readyCore().inkChunkBlobSpec().bucket,
      await this.path(noteId, chunkId),
    );
  }

  async list(): Promise<null> {
    return null;
  }
}

// --- unavailable-ink-chunk-store ---
/**
 * The desktop with no workspace folder open. Ink has nowhere to go there, so
 * every call fails loudly; the bucket is never used on the desktop.
 */
export class UnavailableInkChunkStore implements InkChunkStore {
  async read(_noteId: string, _chunkId: string): Promise<never> {
    throw new InkNoFolderError();
  }
  async write(_noteId: string, _chunkId: string, _bytes: Uint8Array): Promise<never> {
    throw new InkNoFolderError();
  }
  async remove(_noteId: string, _chunkId: string): Promise<never> {
    throw new InkNoFolderError();
  }
  async list(_noteId: string): Promise<never> {
    throw new InkNoFolderError();
  }
}

// --- copy-on-read-ink-chunk-store ---
/**
 * The desktop's folder store, with the legacy bucket behind it for migration.
 *
 * `prepareNote` (run by every load) copies each declared page the folder lacks
 * from the bucket, reads it back, and only when every declared page is in the
 * folder or confirmed absent from the bucket writes the note's migrated
 * marker. A marked note never asks the bucket again, so a page erased here or
 * by a pull stays erased. The bucket is never written or removed here.
 *
 * Before the marker, only pages the note declared when it was opened can be in
 * the bucket. A page minted on this device since (a fresh note's first page, a
 * page added, a page written or erased here) is answered from the folder
 * alone, so an offline or signed-out bucket cannot make it unreadable. A
 * declared legacy page whose bucket read fails still throws: it may hold
 * strokes, and saving over it would lose them.
 */
export class CopyOnReadInkChunkStore implements InkChunkStore {
  /** Per note, this session: ids the note declared when opened, so maybe in the bucket. */
  private readonly legacy = new Map<string, Set<string>>();
  /** Per note, this session: ids written or erased here, never asked of the bucket. */
  private readonly local = new Map<string, Set<string>>();

  constructor(
    private readonly folder: InkChunkStore & InkMigrationMarks,
    private readonly bucket: InkChunkStore,
  ) {}

  async prepareNote(noteId: string, declared: readonly string[]): Promise<void> {
    if (await this.folder.isMigrated(noteId)) return;
    const local = this.localIds(noteId);
    const legacy = this.legacy.get(noteId) ?? new Set<string>();
    for (const id of declared) if (!local.has(id)) legacy.add(id);
    this.legacy.set(noteId, legacy);
    // Nothing to copy, so no marker: it would make an empty strokes folder beside every note opened.
    if (legacy.size === 0) return;
    const settled = await Promise.all(
      [...legacy].map(async (chunkId) => {
        try {
          await this.copyIn(noteId, chunkId);
          return true;
        } catch {
          // The page's own read reports it; the note just stays unmarked.
          return false;
        }
      }),
    );
    if (!settled.every(Boolean)) return;
    try {
      await this.folder.markMigrated(noteId);
    } catch {
      // No marker yet only means the next load settles the note again.
    }
  }

  async read(noteId: string, chunkId: string): Promise<Uint8Array | null> {
    const local = await this.folder.read(noteId, chunkId);
    if (local) return local;
    if (await this.folder.isMigrated(noteId)) return null;
    if (this.localIds(noteId).has(chunkId)) return null;
    const legacy = this.legacy.get(noteId);
    // A note opened this session: only its declared pages can be in the bucket.
    if (legacy && !legacy.has(chunkId)) return null;
    return this.copyIn(noteId, chunkId);
  }

  async write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void> {
    await this.folder.write(noteId, chunkId, bytes);
    this.markLocal(noteId, chunkId);
  }

  async remove(noteId: string, chunkId: string): Promise<void> {
    await this.folder.remove(noteId, chunkId);
    this.markLocal(noteId, chunkId);
  }

  list(noteId: string): Promise<string[] | null> {
    return this.folder.list(noteId);
  }

  /** Remember a page settled here, unless the bucket may still owe this note a copy of it. */
  private markLocal(noteId: string, chunkId: string): void {
    // A legacy page written here is in the folder now; one erased here must not
    // be copied back by the next prepare.
    this.localIds(noteId).add(chunkId);
    this.legacy.get(noteId)?.delete(chunkId);
  }

  private localIds(noteId: string): Set<string> {
    let ids = this.local.get(noteId);
    if (!ids) {
      ids = new Set<string>();
      this.local.set(noteId, ids);
    }
    return ids;
  }

  /**
   * The page from the folder, else copied in from the bucket and read back.
   * `null` when neither holds it. Throws when the bucket read failed.
   */
  private async copyIn(noteId: string, chunkId: string): Promise<Uint8Array | null> {
    const present = await this.folder.read(noteId, chunkId);
    if (present) return present;
    const legacy = await this.bucket.read(noteId, chunkId);
    if (!legacy) return null;
    // A pull may have landed the page while the bucket answered: the folder's
    // copy wins. The folder port has no atomic create-if-absent (its `rename`
    // is copy-then-delete on both adapters), so this re-check narrows the
    // window rather than closing it.
    const landed = await this.folder.read(noteId, chunkId);
    if (landed) return landed;
    await this.folder.write(noteId, chunkId, legacy);
    const copied = await this.folder.read(noteId, chunkId);
    if (!copied || !sameBytes(copied, legacy)) {
      throw new Error(`ink: copy of page ${chunkId} did not read back from the folder`);
    }
    return legacy;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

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
 * Ink notes by their file: every note takes ink. `notes/foo.note.md` keeps its
 * pages in `notes/foo.note.ink/`; a legacy `notes/foo.ink.md` in `notes/foo.ink/`.
 *
 * Strokes pair with a note by file name only. The note id is just how the app
 * asks; it is turned into a path by reading the `weaveforge-id` of the
 * `.md` files on disk, so a note that is renamed, or that comes back from
 * an import under a new id, finds the strokes that sit beside its file.
 *
 * A scan also runs the one-time move out of the old `.ink/<weaveforge-id>/`
 * folder: it COPIES the pages beside the note, checks each copy by hash, and
 * never writes, moves or deletes anything in the old folder. Stroke folders no
 * note owns are reported, never deleted.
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
   * A note is found by the id's first six characters, which its file name
   * carries (`untitled--a83ae3.note.md`): only those files are read. Anything
   * unclear -- no such file, two of them, an ink folder it shares, an old
   * `.ink/<id>/` to copy -- is left to the full scan.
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
    await walkNotes(fs, "", async (entry, kind) => {
      (kind === "unpaired" ? unpaired : notePaths).push(entry.path);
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
      }
    }
    await this.reportStrays(fs, claims, unpaired, legacyIds);
  }

  /**
   * A note the id strip has already made id-less is known by its path in the item id map, one per
   * project folder. Its old `.ink/<id>/` is copied beside it like any other; without this that
   * folder is never copied, because the note no longer carries the id a scan looks for.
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
   * One note file and its legacy `.ink.md` twin are one note, as the notes list
   * shows it: strokes come from the note's own folder, or from the twin's while
   * the note's has no pages yet. Any other set of same-id files is a copy: null.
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
   * Copy `.ink/<id>/` into the note's own folder, once. A page the folder
   * already holds is never overwritten, so a copy cut off half way is finished
   * on the next scan. When every page is across, a record under
   * `.weaveforge/` says so, and the old folder is never copied again -- not
   * even after the user deletes the note's folder.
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
      this.report("info", `ink: copied ${copy.length} file(s) from ${legacy} to ${target}; ${legacy} is left as it was`);
    }
  }

  /**
   * `x/foo.md` and a legacy `x/foo.ink.md` both keep their pages in `x/foo.ink/`.
   * With both present the folder's pages could be either's, so neither note
   * gets strokes until one is renamed; the folder itself is left as it is.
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
      if (claims.has(id)) continue;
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
 * Chunks in the workspace folder, beside their note: `notes/foo.ink/<ulid>.inkb`.
 *
 * The folder is the mirror the user can see, sync and put under git, so this
 * is the store that makes an ink note an ordinary file. It lists the directory,
 * which is what lets a chunk another device wrote appear as an orphan page.
 *
 * That listing is also why handwriting from two sides overlaps instead of
 * fighting: a note has no single "current strokes" value to replace, only a
 * directory of pages. A write adds one, a remove takes the one it names, and
 * nothing here removes a directory -- so settling the text of a note that both
 * sides drew on leaves every page where it was, and the two sets are drawn
 * together.
 *
 * The note id is turned into the note's file by `notes`; nothing here finds
 * strokes by id. A note with no file has no strokes, and writing to it fails.
 */
export class FsInkChunkStore implements InkChunkStore, InkMigrationMarks {
  /**
   * The bytes last read per chunk file, with the size and time they were read at. The
   * same bytes for an unchanged file let the decoded strokes and their outlines, cached
   * by those bytes, be reused: a Text/Ink switch then draws at once instead of decoding
   * every page again.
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
   * The note's legacy bucket pages are all in this folder. A file in the
   * note's own ink folder, so it travels with the chunks through sync and git;
   * it is not a `.inkb`, so `list` never reads it as a page.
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
   * Runs `op` on the note's path under the lock, after checking the note file
   * is still there. A note renamed between finding it and taking the lock is
   * looked up once more, so a page never lands beside a name the note left.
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
 * Every `*.md` under `dir` (as "note"; any note can take ink), and every
 * `*.ink/` folder with no note beside it (as "unpaired"). A strokes folder
 * beside its note -- `foo.note.ink/` by `foo.note.md`, `foo.ink/` by
 * `foo.md` or the legacy `foo.ink.md` -- is not entered; an unpaired one may
 * be a user's own folder, so it is entered too. Hidden entries -- `.git`, the
 * old `.ink/` -- are not entered.
 */
async function walkNotes(
  fs: IWorkspaceFs,
  dir: string,
  visit: (entry: WorkspaceStat, kind: "note" | "unpaired") => Promise<void>,
): Promise<void> {
  const entries = await fs.list(dir);
  const files = new Set(entries.filter((entry) => entry.kind === "file").map((entry) => baseName(entry.path)));
  for (const entry of entries) {
    const name = baseName(entry.path);
    if (name.startsWith(".")) continue;
    if (entry.kind === "dir") {
      if (name.endsWith(INK_STROKES_SUFFIX)) {
        const stem = name.slice(0, -INK_STROKES_SUFFIX.length);
        if (files.has(`${name}.md`) || files.has(`${stem}.md`)) continue;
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
 * The files of `.ink/<id>/` while they still wait to be copied beside the note; empty when there
 * is no such folder, it holds no page, or its record says it was copied. The note must keep
 * `id` until then: the copy finds the folder by it.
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
  const want = await sha256(bytes);
  const part = `${destination}${PART}`;
  try {
    await fs.writeFile(part, bytes);
    if ((await sha256(await fs.readFile(part))) !== want) throw new Error(`${part} did not read back the same as ${source}`);
    await fs.rename(part, destination);
  } catch (err) {
    await fs.remove(part).catch(() => {});
    throw err;
  }
  if ((await sha256(await fs.readFile(destination))) !== want) {
    await fs.remove(destination).catch(() => {});
    throw new Error(`${destination} did not read back the same as ${source}`);
  }
}

async function removeIfEmpty(fs: IWorkspaceFs, dir: string): Promise<void> {
  try {
    if ((await fs.stat(dir)) && (await fs.list(dir)).length === 0) await fs.remove(dir, { recursive: true });
  } catch {
    // An empty folder left behind holds nothing.
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
