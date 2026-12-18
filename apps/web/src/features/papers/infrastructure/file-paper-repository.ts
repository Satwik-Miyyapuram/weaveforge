import type {
  IPaperRepository,
  IWorkspaceFs,
  Paper,
  PaperFilter,
  PaperIdentity,
  PaperSummary,
} from "@weaveforge/core";
import { ConflictError, isSafeWorkspacePath } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";
import { ConflictCopies } from "@/lib/guarded-save";
import { moveFolderToTrash, moveToTrash } from "@/lib/workspace-trash";
import { fromNoteRelativeImages, toNoteRelativeImages } from "@/features/vault/infrastructure/note-image-paths";
import { PAPER_IMAGE_PREFIX } from "@/features/papers/lib/parts";
import { rootOf, type RootLike } from "@/backend/providers/files/file-entity-store";
import { conflictBasePath } from "@/backend/providers/files/conflict-path";

/** A paper file's `relations` (outgoing, `to` a `[[link]]` or id) and custom `fields`. */
export interface PaperExtras {
  relations: { to: string; type: string; [key: string]: unknown }[];
  fields: Record<string, unknown>;
}

/** A paper file as read from the folder. */
interface PaperFileRead {
  path: string;
  text: string;
  paper: Paper;
}

/** A `.paper.md` file the repository could not read, and why. */
export interface PaperFileFailure {
  path: string;
  error: string;
}

/** Options for {@link FilePaperRepository}. */
export interface FilePaperRepositoryOptions {
  /**
   * Write `weaveforge-id` into new files (default false, 0.9.8). A new file then
   * carries no id and the paper is known by its path; `save` returns that path, and
   * the caller uses it as the paper's id. True stamps the caller's id (a share key only).
   */
  writeIds?: boolean;
  /** Runs once, before the first read of this repository (the one-time id strip on open). */
  onOpen?: () => Promise<void>;
  /** Runs after a share stamp is written: the paper's rows move from the path key to the stamped id. */
  rekeyKey?: (from: string, to: string) => Promise<void>;
  /** Names the target a share would clash with (other bytes already there), or null. Runs before the stamp is written. */
  checkShare?: (from: string, to: string) => Promise<string | null>;
}

/** How often a write re-reads and tries again when the file changed under it. */
const WRITE_ATTEMPTS = 3;
/** How many numbered names (`x`, `x-2`, …) a new file or a trash move tries. */
const NAME_ATTEMPTS = 1000;
const PAPER_SUFFIX = ".paper.md";

/**
 * Papers as workspace files (files-first L1): one `<title slug>.paper.md` per paper
 * under `<project>/papers/` (`-2`, `-3`, … when two papers share a title), with the
 * paper's fields in frontmatter and the reader's notes as the body. No database.
 *
 * A paper is identified by its file: its id is the file's `weaveforge-id` when it
 * has one, else the file's path. The file name never holds an id.
 *
 * Parsing and writing are the Rust `paperRowFromFile` / `writePaperRow`, so a write
 * keeps the body, line endings, relations and every key the app does not own. A
 * file that is not a paper is left out of reads and reported by `failures()`; one
 * from a newer app is refused on write.
 *
 * Each call reads the folder.
 */
export class FilePaperRepository implements IPaperRepository {
  private readonly writeIds: boolean;
  /** Each file's last parse, by path: a scan reads every file but parses only the ones whose text changed. */
  private parsed = new Map<string, { text: string; row: Record<string, unknown>; pinned?: boolean }>();
  /** Set once the old ULID stroke pages were renamed this open (see renameInkPages). */
  private renamedPages = false;
  /** Set once the old `paperimg:<user>/<paper>/…` pictures were moved this open (see scan). */
  private movedImages = false;
  /** Per paper, the conflict copy a refused save last wrote. */
  private readonly copies: ConflictCopies;

  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly projectRoot: RootLike,
    options: FilePaperRepositoryOptions = {},
  ) {
    this.writeIds = options.writeIds ?? false;
    this.onOpen = options.onOpen;
    this.rekeyKey = options.rekeyKey;
    this.checkShare = options.checkShare;
    this.copies = new ConflictCopies(fs);
  }

  private readonly rekeyKey: ((from: string, to: string) => Promise<void>) | undefined;
  private readonly checkShare: ((from: string, to: string) => Promise<string | null>) | undefined;

  private readonly onOpen: (() => Promise<void>) | undefined;
  /** Each project folder's open, by folder: a folder switch runs its own pass. */
  private readonly opened = new Map<string, Promise<void>>();

  /** Runs `onOpen` once per project folder; every read and write waits for it. */
  private open(): Promise<void> {
    const folder = rootOf(this.projectRoot);
    let pending = this.opened.get(folder);
    if (!pending) {
      pending = this.onOpen ? this.onOpen() : Promise.resolve();
      this.opened.set(folder, pending);
    }
    return pending;
  }

  /** By id, or by the file's path: a stamped paper stays reachable by the path it had before the stamp. */
  async getById(id: string): Promise<Paper | null> {
    return (await this.readAll()).find((read) => read.paper.id === id || read.path === id)?.paper ?? null;
  }

  async list(filter?: PaperFilter): Promise<Paper[]> {
    let items = (await this.readAll()).map((read) => read.paper);
    if (filter?.status) items = items.filter((p) => p.status === filter.status);
    if (filter?.titleContains) {
      const needle = filter.titleContains.toLowerCase();
      items = items.filter((p) => p.title.toLowerCase().includes(needle));
    }
    if (filter?.arxivId) items = items.filter((p) => p.arxivId === filter.arxivId);
    if (filter?.doi) {
      const doi = typedCore().normalizeDoi(filter.doi);
      items = items.filter((p) => p.doi === doi);
    }
    return items.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  }

  async listSummaries(): Promise<PaperSummary[]> {
    return this.list();
  }

  async findByArxivId(arxivId: string): Promise<Paper | null> {
    return (await this.find((paper) => paper.arxivId === arxivId))?.paper ?? null;
  }

  async findByDoi(doi: string): Promise<Paper | null> {
    const target = typedCore().normalizeDoi(doi);
    return (await this.find((paper) => paper.doi === target))?.paper ?? null;
  }

  async findByTitleKey(key: string): Promise<Paper | null> {
    const core = typedCore();
    return (await this.find((paper) => core.titleKey(paper.title) === key))?.paper ?? null;
  }

  async findIdentityByArxivId(arxivId: string): Promise<PaperIdentity | null> {
    return identityOf(await this.findByArxivId(arxivId));
  }

  async findIdentityByDoi(doi: string): Promise<PaperIdentity | null> {
    return identityOf(await this.findByDoi(doi));
  }

  /** The file that holds paper `id`, or null; refuses when more than one does. */
  async pathOf(id: string): Promise<string | null> {
    return (await this.findById(id))?.path ?? null;
  }

  /**
   * The key a share of paper `ref` is filed under. An id-less paper (`ref` is its path) is
   * stamped with a fresh uuid first, so the share survives a rename or move; a paper that
   * already has an id keeps it. A `ref` that is no paper comes back unchanged.
   */
  async shareKey(ref: string): Promise<string> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const read = await this.findById(ref);
      if (!read) return ref;
      if (isStamped(read)) {
        // A retry after a failed rekey lands here: the rekey is idempotent, so it runs again.
        await this.rekeyKey?.(read.path, read.paper.id);
        return read.paper.id;
      }
      const id = crypto.randomUUID();
      const clash = await this.checkShare?.(read.path, id);
      if (clash) throw new ConflictError(`Can't share: a PDF already exists at ${clash}`);
      const text = withIdLine(read.text, id);
      if (!text) throw new ConflictError(`Paper ${ref} has no frontmatter; not shared.`);
      if (await this.writeIf(read.path, text, read.text)) {
        await this.rekeyKey?.(read.path, id);
        return id;
      }
    }
    throw new ConflictError(`Paper ${ref} kept changing on disk; not shared.`);
  }

  /** The key `shareKey` would return, read only: never stamps. */
  async shareKeyOf(ref: string): Promise<string> {
    const read = await this.findById(ref);
    return read && isStamped(read) ? read.paper.id : ref;
  }

  /** Each paper's id with the file that holds it, from one scan of the papers folder. */
  async files(): Promise<{ paperId: string; path: string }[]> {
    return (await this.readAll()).map((read) => ({ paperId: read.paper.id, path: read.path }));
  }

  /** Every `.paper.md` file that could not be read as a paper, with the reason. */
  async failures(): Promise<PaperFileFailure[]> {
    return (await this.scan()).failures;
  }

  /**
   * Writes the paper; returns the id it is stored under (its path when the new file carries no id).
   * With `seen`, the save is refused (ConflictError) when the file is gone or its summary is no
   * longer `seen.summary`: an outside edit to the summary since the editor opened is kept, and
   * this save goes to a conflict copy beside the file (one per base: a retry updates it).
   */
  async save(entity: Paper, seen?: Paper): Promise<string> {
    await this.open();
    let refused = null as PaperFileRead | null;
    let id: string | null;
    try {
      id = await this.write(
        entity.id,
        (current, read) => {
          if (seen && !current) throw new ConflictError(`Paper ${entity.id} is not on disk; not saved.`);
          if (seen && (current?.summary || undefined) !== (seen.summary || undefined)) {
            refused = read;
            throw new ConflictError(`Paper ${entity.id}'s summary changed on disk; not saved. Reload before saving.`);
          }
          return toRow(entity);
        },
        true,
      );
    } catch (error) {
      if (!refused || !seen) throw error;
      const mine = typedCore().writePaperRow(refused.text, diskRow(toRow(entity), refused.path));
      const copy = await this.copies.keep(entity.id, seen.summary ?? "", refused.path, mine);
      throw new ConflictError(`${refused.path}'s summary changed on disk; your version was kept in ${copy}. Reload before saving.`);
    }
    this.copies.forget(entity.id);
    return id ?? entity.id;
  }

  async setTags(id: string, tags: string[], updatedAt: string): Promise<void> {
    await this.write(id, (current) => current && { ...toRow(current), tags: [...tags], updatedAt }, false);
  }

  /** Every paper's `relations` and `fields` frontmatter (Rust `paperExtrasFromFile`). */
  async listExtras(): Promise<{ paperId: string; extras: PaperExtras }[]> {
    const core = typedCore();
    return (await this.readAll()).map((read) => ({ paperId: read.paper.id, extras: core.paperExtrasFromFile(read.text) }));
  }

  /** The ids of the papers whose frontmatter says `pinned: true`. */
  async listPinnedIds(): Promise<string[]> {
    const core = typedCore();
    return (await this.readAll())
      .filter((read) => {
        const kept = this.parsed.get(read.path);
        if (kept?.text !== read.text) return core.paperPinnedFromFile(read.text);
        return (kept.pinned ??= core.paperPinnedFromFile(read.text));
      })
      .map((read) => read.paper.id);
  }

  /** Sets or clears paper `id`'s `pinned` flag; false when no file holds the paper. */
  async setPinned(id: string, pinned: boolean): Promise<boolean> {
    const core = typedCore();
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const read = await this.findById(id);
      if (!read) return false;
      const text = core.writePaperPinned(read.text, pinned);
      if (text === read.text || (await this.writeIf(read.path, text, read.text))) return true;
    }
    throw new ConflictError(`Paper ${id} kept changing on disk; not pinned.`);
  }

  /**
   * Rewrites paper `id`'s `relations` and/or `fields` to what `change` returns from
   * the current ones; every other key and the body are kept. False when no file
   * holds the paper. Re-reads and re-applies when the file changed under it.
   */
  async updateExtras(
    id: string,
    change: (current: PaperExtras) => Partial<PaperExtras> | Promise<Partial<PaperExtras>>,
  ): Promise<boolean> {
    const core = typedCore();
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const read = await this.findById(id);
      if (!read) return false;
      const text = core.writePaperExtras(read.text, await change(core.paperExtrasFromFile(read.text)));
      if (text === read.text || (await this.writeIf(read.path, text, read.text))) return true;
    }
    throw new ConflictError(`Paper ${id} kept changing on disk; not saved.`);
  }

  async replaceSummary(
    id: string,
    expected: string | undefined,
    next: string,
    updatedAt: string,
  ): Promise<boolean> {
    const read = await this.findById(id);
    if (!read || (read.paper.summary || undefined) !== (expected || undefined)) return false;
    const row = { ...toRow(read.paper), summary: next || undefined, updatedAt };
    const text = typedCore().writePaperRow(read.text, diskRow(stripUndefined(row), read.path));
    return this.writeIf(read.path, text, read.text);
  }

  /**
   * Moves the paper's file, its annotations and comments sidecars and its PDF to
   * `.weaveforge/trash/<day>/<path>`, all under one day; never unlinks. The PDF is
   * left when another paper still points at it, a paper file cannot be read, or it
   * is not a workspace path.
   */
  async delete(id: string): Promise<void> {
    await this.open();
    const read = await this.findById(id);
    if (!read) return;
    const core = typedCore();
    const now = Date.now();
    await moveToTrash(this.fs, read.path, now);
    const ink = core.inkStrokesDir(read.path);
    if ((await this.fs.stat(ink))?.kind === "dir") await moveFolderToTrash(this.fs, ink, now);
    for (const sidecar of [core.annotationsFilePath(read.path), core.commentsFilePath(read.path)]) {
      if (await this.fs.stat(sidecar)) await moveToTrash(this.fs, sidecar, now);
    }
    const pdf = read.paper.pdfPath;
    if (!pdf || !isSafeWorkspacePath(pdf) || !(await this.fs.stat(pdf))) return;
    // A file that does not parse may still point at this PDF, so it counts as a user (F97-P2-25).
    const { reads, failures } = await this.scan();
    const others = failures.length > 0 || reads.some((other) => other.paper.pdfPath === pdf);
    if (!others) await moveToTrash(this.fs, pdf, now);
  }

  /**
   * Writes the row `rowFor` gives for the paper's current state. When the file
   * changed between the read and the write, reads again and re-applies, so an edit
   * made outside the app to anything the row does not carry is kept.
   */
  private async write(
    id: string,
    rowFor: (current: Paper | null, read: PaperFileRead | null) => Record<string, unknown> | null,
    create: boolean,
  ): Promise<string | null> {
    let seen = false;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const read = await this.findById(id);
      // A file read on an earlier attempt and gone now was trashed or moved mid-save: never recreate it.
      if (!read && seen) throw new ConflictError(`Paper ${id} was removed on disk; not saved.`);
      seen = read !== null;
      if (!read && !create) return null;
      const row = rowFor(read?.paper ?? null, read);
      if (!row) return null;
      if (!read && !this.writeIds) delete row.id;
      const path = read?.path ?? (await this.newPath(String(row.title ?? "")));
      const text = typedCore().writePaperRow(read?.text ?? null, diskRow(stripUndefined(row), path));
      if (await this.writeIf(path, text, read?.text ?? null)) return fromRow(row, path).id;
    }
    throw new ConflictError(`Paper ${id} kept changing on disk; not saved.`);
  }

  /** `<papers>/<Title>.paper.md`, or the first free ` n` name, as notes are named. */
  private async newPath(title: string): Promise<string> {
    const core = typedCore();
    const base = `${core.entityDir("paper", rootOf(this.projectRoot))}/${core.itemFileName(title)}`;
    for (let n = 1; n <= NAME_ATTEMPTS; n += 1) {
      const path = n === 1 ? `${base}${PAPER_SUFFIX}` : `${base} ${n}${PAPER_SUFFIX}`;
      if (!(await this.fs.stat(path))) return path;
    }
    throw new ConflictError(`${base}${PAPER_SUFFIX}: no free name; not saved.`);
  }

  /** Writes only if the file is still `expected`; without `writeTextIf` it refuses. */
  private async writeIf(path: string, text: string, expected: string | null): Promise<boolean> {
    if (!this.fs.writeTextIf) {
      throw new Error(`${path}: this workspace has no conditional write; not saved.`);
    }
    if (expected === null) await this.fs.mkdirp(parentOf(path));
    return this.fs.writeTextIf(path, text, expected);
  }

  private async find(match: (paper: Paper) => boolean): Promise<PaperFileRead | null> {
    return (await this.readAll()).find((read) => match(read.paper)) ?? null;
  }

  /** The file of paper `id` (or of its path, once stamped); refuses when more than one file claims it. */
  private async findById(id: string): Promise<PaperFileRead | null> {
    const reads = (await this.readAll()).filter((read) => read.paper.id === id || read.path === id);
    if (reads.length > 1) {
      throw new ConflictError(
        `Paper ${id} is in more than one file (${reads.map((read) => read.path).join(", ")}); not saved.`,
      );
    }
    return reads[0] ?? null;
  }

  private async readAll(): Promise<PaperFileRead[]> {
    return (await this.scan()).reads;
  }

  /**
   * Every `.paper.md` under `<project>/papers/` but conflict copies, in walk order: read, or why not.
   * A file that cannot be read is a failure too, so it never empties the list.
   */
  private async scan(): Promise<{ reads: PaperFileRead[]; failures: PaperFileFailure[] }> {
    await this.open();
    const core = typedCore();
    const dir = core.entityDir("paper", rootOf(this.projectRoot));
    const reads: PaperFileRead[] = [];
    const failures: PaperFileFailure[] = [];
    if (!(await this.fs.stat(dir))) return { reads, failures };
    const paths: string[] = [];
    const inked = new Set<string>();
    for await (const entry of this.fs.walk(dir)) {
      if (entry.path.endsWith(PAPER_SUFFIX) && conflictBasePath(entry.path) === null) paths.push(entry.path);
      const ink = /^(.*\.paper)\.ink\/(?!page-)[^/]+\.inkb$/.exec(entry.path);
      if (ink) inked.add(`${ink[1]}.md`);
    }
    if (!this.renamedPages) {
      // Once per open, before any reader holds a page's old name.
      this.renamedPages = true;
      await this.renameInkPages(paths.filter((path) => inked.has(path)));
    }
    // Read together, not one after another: one IPC round trip each held the workspace load.
    const readAll = () => Promise.allSettled(paths.map((path) => this.fs.readText(path)));
    let texts = await readAll();
    if (!this.movedImages) {
      // Once per open: old bucket pictures move into each paper's `.paper.ink` folder.
      this.movedImages = true;
      const legacy = texts.flatMap((read, i) =>
        read.status === "fulfilled" && (read.value.includes(PAPER_IMAGE_PREFIX) || read.value.includes("assets/papers/")) ?[{ path: paths[i]!, text: read.value }] : [],
      );
      // Loaded only when a paper still names one: a one-off repair stays out of the first load.
      const move = async () => (await import("@/features/notes/infrastructure/legacy-image-move")).moveLegacyImages(this.fs, legacy);
      if (legacy.length && (await move().catch(() => false))) texts = await readAll();
    }
    const parsed = new Map<string, { text: string; row: Record<string, unknown>; pinned?: boolean }>();
    texts.forEach((read, i) => {
      const path = paths[i]!;
      try {
        if (read.status === "rejected") throw read.reason;
        const text = read.value;
        const kept = this.parsed.get(path);
        const entry = kept?.text === text ? kept : { text, row: core.paperRowFromFile(text) };
        parsed.set(path, entry);
        reads.push({ path, text, paper: fromRow(entry.row, path) });
      } catch (error) {
        failures.push({ path, error: error instanceof Error ? error.message : String(error) });
      }
    });
    // Two files with one `weaveforge-id` (a copied file, a sync conflict) would read as one paper
    // that can never be merged: the first by path keeps the id, each other is known by its path.
    const claimed = new Set<string>();
    for (const read of [...reads].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      if (!isStamped(read)) continue;
      if (claimed.has(read.paper.id)) read.paper = { ...read.paper, id: read.path };
      else claimed.add(read.paper.id);
    }
    // Only the files this walk saw: a deleted or unreadable file drops out.
    this.parsed = parsed;
    return { reads, failures };
  }

  /** Renames each paper's old ULID stroke pages to `page-<n>`, and its ink header with them. One that fails is left as it was. */
  private async renameInkPages(paths: readonly string[]): Promise<void> {
    if (!paths.length) return;
    const { renameLegacyInkPagesNamedIn } = await import("@/features/notes/infrastructure/ink-page-rename");
    for (const path of paths) {
      try {
        await renameLegacyInkPagesNamedIn(this.fs, typedCore().inkStrokesDir(path), { path, text: await this.fs.readText(path) });
      } catch {
        // Changed on disk or not writable: the old names still read.
      }
    }
  }
}

/** A paper as the row the Rust writer takes: absent fields are left out. */
/** A paper whose file carries its own id; an id-less paper's id is its path (see fromRow). */
function isStamped(read: PaperFileRead): boolean {
  return read.paper.id !== read.path;
}

/**
 * The text with a `weaveforge-id` line added as the first frontmatter key, the value as JSON
 * (the codec's `key: <JSON>` form). `writePaperRow` cannot do this: it only rewrites a file
 * whose id already matches the row. Null when the text has no frontmatter to add to.
 */
function withIdLine(text: string, id: string): string | null {
  const eol = text.startsWith("---\r\n") ? "\r\n" : text.startsWith("---\n") ? "\n" : null;
  if (!eol) return null;
  // Replace any existing id line (even an empty one) so the frontmatter keeps exactly one.
  const lines = text.split(eol);
  const close = lines.findIndex((line, index) => index > 0 && line === "---");
  const end = close === -1 ? lines.length : close;
  const kept = lines.slice(1, end).filter((line) => !/^weaveforge-id:/.test(line));
  return [lines[0], `weaveforge-id: ${JSON.stringify(id)}`, ...kept, ...lines.slice(end)].join(eol);
}

function toRow(paper: Paper): Record<string, unknown> {
  return stripUndefined({ ...paper });
}

/** The row as the file keeps it: the summary's pictures linked relative to the paper, as a note's are. */
function diskRow(row: Record<string, unknown>, path: string): Record<string, unknown> {
  return typeof row.summary === "string" ? { ...row, summary: toNoteRelativeImages(row.summary, path, PAPER_IMAGE_PREFIX) } : row;
}

function stripUndefined(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}

/**
 * The row a file holds as a `Paper`: a file without `weaveforge-id` is the paper
 * at `path`. A missing stamp stays missing, so a write never adds an empty one.
 */
function fromRow(row: Record<string, unknown>, path: string): Paper {
  const summary = typeof row.summary === "string" ? fromNoteRelativeImages(row.summary, path, PAPER_IMAGE_PREFIX) : row.summary;
  return { ...row, ...(summary === undefined ? {} : { summary }), id: typeof row.id === "string" && row.id ? row.id : path } as unknown as Paper;
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

function identityOf(paper: Paper | null): PaperIdentity | null {
  return paper ? { id: paper.id, title: paper.title, status: paper.status } : null;
}
