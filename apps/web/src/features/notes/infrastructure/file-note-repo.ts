/**
 * Notes as workspace files (0.9.5 files-first, L3): one
 * `<root>/notes/<name>.note.md` per note (no id in the name), frontmatter `title`,
 * `parent`, `order`, `pinned`, `folder`, `created-at`, `updated-at`; the body
 * is the markdown.
 *
 * Laws (proved in test/file-note-repo.test.ts):
 * - A saved note reads back unchanged, an empty body included.
 * - CRLF in a body is stored as LF, once: saving the same note again writes nothing.
 * - Changing only `sortOrder` changes only the `order` line.
 * - A save that would make a note its own ancestor is refused and writes nothing.
 * - A save keeps the path and every field it does not own.
 * - A save never overwrites a file changed since it was read; a stale `save` puts the page in a conflict copy.
 * - `add` and `update` refuse a blank title or another note's title, as the Rust repo does.
 * - A guarded `update` (one with `baseBody`) never drops an outside edit: the
 *   file's text is kept as a conflict copy, then the caller's text is written.
 *
 * - An ink note's `<!-- weaveforge-ink … -->` header is not in its `.md`: it is
 *   `ink.json` in the note's strokes folder (`foo.note.ink/`). A header still in a
 *   `.md` wins, and loading moves it out (ink.json written first, then the `.md`).
 *
 * Canvas notes are `<Title>.canvas` JSON Canvas files: the file text is the body, the file name the title; they carry no parent or order.
 */
import { fromNoteRelativeImages, toNoteRelativeImages } from "@/features/vault/infrastructure/note-image-paths";
import {
  ConflictError,
  NotFoundError,
  VaultPageValidationError,
  type EditVaultPageInput,
  type EditedVaultPage,
  type IVaultPageManager,
  type IVaultPageRepository,
  type IWorkspaceFs,
  type NewVaultPageInput,
  type VaultPage,
  type VaultPageFilter,
  type VaultPageSummary,
  type VaultPageTreeNode,
} from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { moveFolderToTrash, moveToTrash } from "@/lib/workspace-trash";
import { rootOf, type RootLike } from "@/backend/providers/files/file-entity-store";
import { aliasItem, itemKey } from "@/backend/providers/files/legacy-item-ids";
import { EMPTY_CANVAS_TEXT } from "@/features/canvas/application/canvas-doc";
import { rawFileExtension } from "@/lib/file-views";

const TYPE = "vault_page";
const SUFFIX = ".note.md";
/** A note that was ink only before 0.9.7 stays its legacy `.ink.md` file, typed `ink_page` (see migration-097 keepLegacyInk). */
const INK_TYPE = "ink_page";
const INK_SUFFIX = ".ink.md";
/** The ink header of a `.note.md`, as JSON, inside its strokes folder. */
const INK_META = "ink.json";
const PREVIEW = 200;
const DATED = /^\d{4}-\d{2}-\d{2}/;
/** A guarded update re-reads and re-plans this many times when the file keeps changing under it. */
const ATTEMPTS = 3;

/** The file changed between the read and the checked write. */
class ChangedOnDiskError extends Error {}

interface Found {
  path: string;
  text: string;
  page: VaultPage;
  /** The text of the note's `ink.json`, when it has one. */
  meta?: string;
  /** How many `../` the file's own relative image links climb, when it has any. */
  hops?: number;
}

/** A relative image link, as files exported before 0.9.7 spell them: `](../../assets/notes/…)`. */
const RELATIVE_ASSET = /\]\(((?:\.\.\/)*)assets\/(?:notes|papers|report)\//;

/** The body with its relative image links turned into the `vault:` / `paperimg:` refs the app reads. */
function fromRelativeLinks(body: string): string {
  const core = readyCore();
  const refs = core.planAssetReanchor(body, [], []).unresolved;
  if (!refs.length) return body;
  return core.fromRelativeBlobLinks(body, Object.fromEntries(refs.map((r) => [r.folderPath, r.storagePath])));
}

/** Where a `.note.md` keeps its ink header; none for any other file. */
function inkMetaPath(path: string): string | null {
  return path.endsWith(SUFFIX) ? `${readyCore().inkStrokesDir(path)}/${INK_META}` : null;
}

/** An `ink.json`'s keys, or null when it does not read as a JSON object. */
function inkMetaRecord(meta: string | undefined): Record<string, unknown> | null {
  if (meta === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(meta);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** True when an `ink.json` orders a page under an old ULID name. */
function namesOldPage(meta: string | undefined): boolean {
  const order = inkMetaRecord(meta)?.["ink-page-order"];
  return Array.isArray(order) && order.some((id) => typeof id === "string" && !id.startsWith("page-"));
}

/** A note's ink meta as the `ink.json` text it is stored as. */
function inkMetaText(meta: Parameters<ReturnType<typeof readyCore>["writeInkNoteMeta"]>[0]): string {
  const fields = Object.entries(readyCore().writeInkNoteMeta(meta)).filter(([, value]) => value !== null && value !== undefined);
  return `${JSON.stringify(Object.fromEntries(fields), null, 2)}\n`;
}

/** What a file and its ink.json hold together, as the session remembers it. */
function stored(f: { text: string; meta?: string }): string {
  return f.meta === undefined ? f.text : `${f.text}\u0000${f.meta}`;
}

function parse(path: string, text: string, meta?: string): Found | null {
  const core = readyCore();
  const { frontmatter, body: raw } = core.readFrontmatter(text);
  const relative = RELATIVE_ASSET.exec(raw);
  const body = fromNoteRelativeImages(relative ? fromRelativeLinks(raw) : raw, path);
  const field = (key: string) => core.frontmatterString(frontmatter, key);
  const stamped = field("weaveforge-id");
  const type = field("weaveforge-type");
  // 0.9.8: a note file without an id (hand-written, Obsidian) is the note at its path.
  const ink = path.endsWith(INK_SUFFIX);
  if (type === undefined ? stamped !== undefined : type !== (ink ? INK_TYPE : TYPE)) return null;
  const id = stamped || path;
  const inkMeta = !ink && !core.isInkNoteBody(body) ? inkMetaRecord(meta) : null;
  const page: VaultPage = {
    id,
    title: field("title") ?? (stamped ?? path.slice(path.lastIndexOf("/") + 1, -(ink ? INK_SUFFIX : SUFFIX).length)),
    // A legacy .ink.md keeps its ink meta in the frontmatter: the body gets the ink header, as Rust deserialize does, so it opens as ink.
    body: ink
      ? core.writeInkNoteBody(core.readInkNoteMeta(frontmatter), body.trimStart())
      : inkMeta
        ? core.writeInkNoteBody(core.readInkNoteMeta(inkMeta), body)
        : body,
    sortOrder: Number(field("order") ?? 0) || 0,
    createdAt: field("created-at") ?? "",
    updatedAt: field("updated-at") ?? "",
  };
  const parent = field("parent");
  if (parent) page.parentId = parent;
  if (field("pinned") === "true") page.pinned = true;
  if (field("folder") === "true") page.folder = true;
  const found: Found = relative ? { path, text, page, hops: relative[1]!.length / 3 } : { path, text, page };
  if (meta !== undefined) found.meta = meta;
  return found;
}

/**
 * A raw file (`<Title>.canvas`, `.base`, or an extension a mod's file view
 * registered): its whole text is the body, its file name the title.
 */
function parseCanvas(path: string, text: string): Found {
  const page: VaultPage = { id: path, title: noteName(path), body: text, kind: "canvas", sortOrder: 0, createdAt: "", updatedAt: "" };
  return { path, text, page };
}

function parseAny(path: string, text: string, meta?: string): Found | null {
  return rawFileExtension(path) ? parseCanvas(path, text) : parse(path, text, meta);
}

/** The fields this repo owns, in a fixed order, so two pages compare by what the file stores. */
function owned(p: VaultPage): string {
  return JSON.stringify([p.title, lf(p.body), p.parentId ?? null, p.sortOrder, !!p.pinned, !!p.folder, p.createdAt, p.updatedAt, p.kind ?? null]);
}

/**
 * True when the page in `found` is no longer the one the caller started from: `seen` when given, else the
 * page in `loadedText` (what this repo last read or wrote). Keys the repo does not own never count.
 */
function changedSince(found: Found, seen: VaultPage | undefined, loadedText: string | undefined): boolean {
  if (seen !== undefined) return owned(seen) !== owned(found.page);
  if (loadedText === undefined || loadedText === stored(found)) return false;
  const [text, meta] = loadedText.split("\u0000");
  const before = parseAny(found.path, text ?? "", meta)?.page;
  return JSON.stringify(before) !== JSON.stringify(found.page);
}

/** `[[Name]]`, `[[Name|alias]]` or `[[Name#heading]]`: Obsidian's link to a note by name. */
const LINK = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/;

/** The note file's name without `.note.md` (or a raw file's without its extension): what a `[[Name]]` link names. */
function noteName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const raw = rawFileExtension(name);
  return raw ? name.slice(0, -raw.length) : name.replace(/\.note\.md$/, "");
}

/** The one note a `[[Name]]` names: by file name, else by title, ignoring case; none when unclear. */
function linked(all: readonly Found[], link: string): Found | undefined {
  const name = LINK.exec(link)?.[1]?.trim().toLowerCase();
  if (!name) return undefined;
  for (const key of [(f: Found) => noteName(f.path), (f: Found) => f.page.title]) {
    const hits = all.filter((f) => key(f).toLowerCase() === name);
    if (hits.length) return hits.length === 1 ? hits[0] : undefined;
  }
  return undefined;
}

/** 0.9.8: `parent: "[[Name]]"` becomes that note's id; a link to no one note sits at the root. */
function resolveLinkedParents(all: readonly Found[]): void {
  for (const f of all) {
    if (!f.page.parentId || !LINK.test(f.page.parentId)) continue;
    const parent = linked(all, f.page.parentId);
    if (parent) f.page.parentId = parent.page.id;
    else delete f.page.parentId;
  }
}

/** The `parent:` to write: the file's own link while it still names that parent; an id-less parent as `[[its name]]`. */
function parentField(all: readonly Found[], old: unknown, parentId: string | undefined): string | undefined {
  if (!parentId) return undefined;
  if (typeof old === "string" && LINK.test(old) && linked(all, old)?.page.id === parentId) return old;
  const parent = all.find((f) => f.page.id === parentId);
  if (parent?.path === parentId && linked(all, `[[${noteName(parentId)}]]`) === parent) return `[[${noteName(parentId)}]]`;
  return parentId;
}

function summary({ body, ...rest }: VaultPage): VaultPageSummary {
  return { ...rest, bodyPreview: body.slice(0, PREVIEW) };
}

function byOrder(a: { sortOrder: number; title: string }, b: { sortOrder: number; title: string }): number {
  return a.sortOrder - b.sortOrder || a.title.localeCompare(b.title);
}

export class FileNoteRepository implements IVaultPageRepository, IVaultPageManager {
  /** Per id, the file text this repo last read or wrote: `save` expects the file to still hold that page. */
  private readonly loaded = new Map<string, string>();
  /** Whether this open already renamed old ULID stroke pages. */
  private renamedPages = false;
  /** Ink folders the last walk saw an old ULID page in. */
  private legacyInkDirs = new Set<string>();
  /** Per page id, the conflict copy this repo last wrote for it, its base and its file text: a retry from that base reuses it. */
  private readonly copies = new Map<string, { id: string; base: string; text: string }>();

  constructor(
    private readonly fs: IWorkspaceFs,
    /** Project folder the `notes/` folder sits in ("" for the workspace root). */
    private readonly root: RootLike,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** The id `id` stands for: the path a page saved under a minted id took, else `id` itself. */
  private key(id: string): string {
    return itemKey(this.fs, id);
  }

  private get dir(): string {
    const root = rootOf(this.root);
    return root ? `${root}/notes` : "notes";
  }

  /** The file a canvas titled `title` is saved as. */
  private canvasPath(title: string): string {
    return `${this.dir}/${canvasName(title)}.canvas`;
  }

  /** The file a new note titled `title` is saved as: its file name, numbered past any file taken (case-insensitive). */
  private newNotePath(all: readonly Found[], title: string): string {
    const name = readyCore().itemFileName(title);
    const used = (path: string) => all.some((f) => f.path.toLowerCase() === path.toLowerCase());
    let path = `${this.dir}/${name}${SUFFIX}`;
    for (let n = 2; used(path); n += 1) path = `${this.dir}/${name} ${n}${SUFFIX}`;
    return path;
  }

  /** Every note file, twins included. */
  private async readFiles(): Promise<Found[]> {
    if (!(await this.fs.stat(this.dir))) return [];
    const found: Found[] = [];
    const paths: string[] = [];
    const metas = new Set<string>();
    const legacy = new Set<string>();
    for await (const entry of this.fs.walk(this.dir)) {
      if (entry.path.endsWith(SUFFIX) || entry.path.endsWith(INK_SUFFIX) || rawFileExtension(entry.path)) paths.push(entry.path);
      else if (entry.path.endsWith(`/${INK_META}`)) metas.add(entry.path);
      else if (/\/(?!page-)[^/]+\.inkb$/.test(entry.path)) legacy.add(entry.path.slice(0, entry.path.lastIndexOf("/")));
    }
    this.legacyInkDirs = legacy;
    // Read together, not one after another: one IPC round trip each held the workspace load.
    const read = (path: string | null) => (path !== null && metas.has(path) ? this.fs.readText(path) : undefined);
    const [texts, metaTexts] = await Promise.all([
      Promise.all(paths.map((path) => this.fs.readText(path))),
      Promise.all(paths.map((path) => read(inkMetaPath(path)))),
    ]);
    texts.forEach((text, i) => {
      const parsed = parseAny(paths[i]!, text, metaTexts[i]);
      if (parsed) found.push(parsed);
    });
    return found;
  }

  private async readAll(): Promise<Found[]> {
    let found = await this.readFiles();
    if (await this.moveInkHeaders(found)) found = await this.readFiles();
    if (!this.renamedPages) {
      // Once per open, before any editor holds a page's old name.
      this.renamedPages = true;
      // Loaded here, not at the top: one-off repairs stay out of every screen's first load.
      const { moveLegacyImages, trashUnnamedLegacyImages } = await import("./legacy-image-move");
      if (await this.renameInkPages(found)) found = await this.readFiles();
      if (await moveLegacyImages(this.fs, found).catch(() => false)) found = await this.readFiles();
      // Old pictures no note names any more would keep their ids in the workspace for good.
      await trashUnnamedLegacyImages(this.fs).catch(() => false);
    }
    // An `.ink.md` and a `.note.md` with one id are one note: the `.note.md` holds it.
    const held = new Set(found.filter((f) => !f.path.endsWith(INK_SUFFIX)).map((f) => f.page.id));
    found = found.filter((f) => !f.path.endsWith(INK_SUFFIX) || !held.has(f.page.id));
    found.sort((a, b) => a.path.localeCompare(b.path));
    resolveLinkedParents(found);
    // Two files can carry one id (a copied file, an old mirror's twin): the first one is the note, as `find` reads it.
    const ids = new Set<string>();
    for (const f of found) {
      if (ids.has(f.page.id)) continue;
      ids.add(f.page.id);
      this.loaded.set(f.page.id, stored(f));
    }
    return found;
  }

  /**
   * Moves the ink header out of each `.note.md` that still holds one into its
   * ink.json (written first, so the header is never only in memory). A file
   * that changed meanwhile is left for the next load. True when one moved.
   */
  private async moveInkHeaders(found: readonly Found[]): Promise<boolean> {
    const core = readyCore();
    let moved = false;
    for (const f of found) {
      if (!f.path.endsWith(SUFFIX) || !core.isInkNoteBody(core.readFrontmatter(f.text).body)) continue;
      try {
        // First in the list, so `put` writes this file and not a twin `.ink.md` with its id.
        await this.put([f, ...found.filter((other) => other !== f)], f.page);
        moved = true;
      } catch {
        // Changed on disk or not writable: the header stays in the .md, which still reads.
      }
    }
    return moved;
  }

  /**
   * Renames each note's, canvas's and old `.ink.md`'s ULID stroke pages to `page-<n>`.
   * A file that fails is left for the next open. True when one changed.
   */
  private async renameInkPages(found: readonly Found[]): Promise<boolean> {
    const { renameLegacyInkPages, renameLegacyInkPagesNamedIn } = await import("./ink-page-rename");
    let renamed = false;
    // Only a folder with an old page, or an ink.json naming one, has anything to rename: no look into the rest.
    const old = (dir: string, meta?: string) => this.legacyInkDirs.has(dir) || namesOldPage(meta);
    for (const f of found) {
      try {
        let changed = false;
        if (f.path.endsWith(SUFFIX) && !old(readyCore().inkStrokesDir(f.path), f.meta)) continue;
        if (f.path.endsWith(".canvas") && !old(`${f.path}.ink`)) continue;
        if (f.path.endsWith(SUFFIX)) changed = await renameLegacyInkPages(this.fs, readyCore().inkStrokesDir(f.path), f.meta);
        else if (f.path.endsWith(".canvas")) changed = await renameLegacyInkPages(this.fs, `${f.path}.ink`, undefined);
        else if (f.path.endsWith(INK_SUFFIX)) changed = await renameLegacyInkPagesNamedIn(this.fs, readyCore().inkStrokesDir(f.path), f);
        if (changed) renamed = true;
      } catch {
        // Changed on disk or not writable: the old names still read.
      }
    }
    return renamed;
  }

  async getById(id: string): Promise<VaultPage | null> {
    id = this.key(id);
    return (await this.readAll()).find((f) => f.page.id === id)?.page ?? null;
  }

  /** The file that holds note `id`, or null. */
  async pathOf(id: string): Promise<string | null> {
    id = this.key(id);
    return (await this.readAll()).find((f) => f.page.id === id)?.path ?? null;
  }

  async list(filter: VaultPageFilter = {}): Promise<VaultPage[]> {
    const needle = filter.query?.toLowerCase();
    const parentId = filter.parentId ? this.key(filter.parentId) : filter.parentId;
    return (await this.readAll())
      .map((f) => f.page)
      .filter((p) => parentId === undefined || (p.parentId ?? null) === parentId)
      .filter((p) => !needle || `${p.title}\n${p.body}`.toLowerCase().includes(needle));
  }

  async listSummaries(): Promise<VaultPageSummary[]> {
    return (await this.list()).map(summary);
  }

  async getTree(): Promise<VaultPageTreeNode<VaultPageSummary>[]> {
    const pages = (await this.listSummaries()).sort(byOrder);
    const nodes = new Map(pages.map((page) => [page.id, { page, children: [] as VaultPageTreeNode<VaultPageSummary>[] }]));
    const roots: VaultPageTreeNode<VaultPageSummary>[] = [];
    for (const page of pages) {
      const node = nodes.get(page.id);
      const parent = page.parentId ? nodes.get(page.parentId) : undefined;
      if (node) (parent ? parent.children : roots).push(node);
    }
    return roots;
  }

  async titleTaken(title: string, exceptId?: string): Promise<boolean> {
    const key = readyCore().normalizeTitleKey(title);
    const except = exceptId === undefined ? undefined : this.key(exceptId);
    return (await this.list()).some((p) => p.id !== except && readyCore().normalizeTitleKey(p.title) === key);
  }

  /**
   * Writes the whole page. The page in the file must still be `seen`, the page as the caller read it;
   * without it, the one this repo last read or wrote (any read refreshes that, so callers that hold a page
   * for a while should pass `seen`). If another writer changed it, that edit is kept, this page goes to a
   * conflict copy (one per page: a retry updates it), and the save fails with ConflictError until the page
   * is read again. Keys the repo does not own never count.
   */
  async save(page: VaultPage, seen?: VaultPage): Promise<void> {
    page = this.resolved(page);
    const loadedText = this.loaded.get(page.id);
    // A copy is reused only by a retry from the same base with the same title.
    const base = `${seen === undefined ? (loadedText ?? "") : owned(seen)}\n${page.title}`;
    const all = await this.readAll();
    const found = all.find((f) => f.page.id === page.id);
    const conflict = async (path: string): Promise<never> => {
      await this.keepConflictCopy(await this.readAll(), page, base);
      if (loadedText !== undefined) this.loaded.set(page.id, loadedText);
      throw new ConflictError(`${path} changed on disk; your version was kept as a conflict copy. Reload before saving.`);
    };
    if (found && changedSince(found, seen, loadedText)) return conflict(found.path);
    try {
      await this.put(all, page);
    } catch (error) {
      // Another writer got in between the read and the write: their edit stays, this page goes to a copy.
      if (found && error instanceof ChangedOnDiskError) return conflict(found.path);
      throw error;
    }
    this.copies.delete(page.id);
  }

  /**
   * Keeps `page` in its conflict copy: the one this repo wrote last for that page, when it came from the same
   * `base` and the file still holds what was written (the same body is not written again), else a new copy.
   * A copy edited or removed since, or from another base, is left alone.
   */
  private async keepConflictCopy(all: readonly Found[], page: VaultPage, base: string): Promise<void> {
    const last = this.copies.get(page.id);
    const held = last && last.base === base && all.find((f) => f.page.id === last.id);
    if (last && held && held.text === last.text) {
      const body = lf(page.body);
      if (held.page.body !== body) await this.put(all, { ...held.page, body, updatedAt: this.now() });
      this.copies.set(page.id, { id: last.id, base, text: this.loaded.get(last.id) ?? held.text });
      return;
    }
    const id = await this.conflictCopy(all, page);
    const text = this.loaded.get(id);
    if (text !== undefined) this.copies.set(page.id, { id, base, text });
  }

  async add(input: NewVaultPageInput): Promise<VaultPage> {
    const title = input.kind === "canvas" ? canvasName(input.title.trim()) : input.title.trim();
    if (!title) throw new VaultPageValidationError("Page title is required.");
    const all = await this.readAll();
    if (input.kind === "canvas") {
      if (taken(all, title)) throw new VaultPageValidationError(`A note titled “${title}” already exists.`);
      const now = this.now();
      const page: VaultPage = {
        id: this.canvasPath(title),
        title,
        body: lf(input.body ?? EMPTY_CANVAS_TEXT),
        kind: "canvas",
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      };
      await this.put(all, page);
      return page;
    }
    if (input.parentId && !all.some((f) => f.page.id === input.parentId)) {
      throw new NotFoundError(`No vault page with id "${input.parentId}".`);
    }
    if (taken(all, title)) throw new VaultPageValidationError(`A note titled “${title}” already exists.`);
    const now = this.now();
    const page: VaultPage = {
      id: this.newNotePath(all, title),
      title,
      body: lf(input.body ?? ""),
      sortOrder: input.sortOrder ?? 0,
      createdAt: input.createdAt && DATED.test(input.createdAt) ? input.createdAt : now,
      updatedAt: now,
    };
    if (input.parentId) page.parentId = input.parentId;
    if (input.folder) page.folder = true;
    await this.put(all, page);
    return page;
  }

  async update(id: string, input: EditVaultPageInput): Promise<EditedVaultPage> {
    id = this.key(id);
    if (typeof input.parentId === "string") input = { ...input, parentId: this.key(input.parentId) };
    const core = readyCore();
    const copies: string[] = [];
    /** Outside texts already kept as a copy, so a retry does not copy them twice. */
    const kept = new Set<string>();
    for (let attempt = 1; ; attempt += 1) {
      const all = await this.readAll();
      const old = all.find((f) => f.page.id === id)?.page;
      if (!old) throw new NotFoundError(`No vault page with id "${id}".`);
      const title = input.title === undefined ? old.title : input.title.trim();
      if (!title) throw new VaultPageValidationError("Page title is required.");
      if (core.normalizeTitleKey(title) !== core.normalizeTitleKey(old.title) && taken(all, title, id)) {
        throw new VaultPageValidationError(`A note titled “${title}” already exists.`);
      }
      if (typeof input.parentId === "string") {
        if (!all.some((f) => f.page.id === input.parentId)) {
          throw new NotFoundError(`No vault page with id "${input.parentId}".`);
        }
        if (makesCycle(all, id, input.parentId)) {
          throw new VaultPageValidationError("A note cannot be moved inside itself.");
        }
      }
      const next: VaultPage = { ...old, title };
      if (input.body !== undefined) {
        const mine = lf(input.body);
        // As LF: git's autocrlf checks a note out with CRLF, the same text.
        const theirs = lf(old.body);
        const outside =
          input.baseBody !== undefined &&
          theirs !== mine &&
          theirs !== lf(input.baseBody) &&
          !(input.sessionDigests ?? []).includes(core.digestText(theirs));
        if (outside && !kept.has(theirs)) {
          copies.push(await this.conflictCopy(all, old));
          kept.add(theirs);
        }
        next.body = mine;
      }
      if (input.parentId === null) delete next.parentId;
      else if (input.parentId !== undefined) next.parentId = input.parentId;
      if (input.pinned === true) next.pinned = true;
      else if (input.pinned === false) delete next.pinned;
      if (
        next.title === old.title &&
        next.body === old.body &&
        next.parentId === old.parentId &&
        next.pinned === old.pinned
      ) {
        return withCopies(old, copies);
      }
      next.updatedAt = this.now();
      try {
        await this.put(all, next);
        return withCopies(next, copies);
      } catch (error) {
        // Unguarded, a changed file is refused as `save` refuses it. Guarded,
        // re-read: the outside text is then kept as a copy before mine is written.
        if (!(error instanceof ChangedOnDiskError) || input.baseBody === undefined || attempt >= ATTEMPTS) throw error;
      }
    }
  }

  async remove(id: string): Promise<void> {
    await this.delete(id);
  }

  /** Saves `of`'s current text as a new note beside it, titled as the Rust guard titles it; returns its id. */
  private async conflictCopy(all: readonly Found[], of: VaultPage): Promise<string> {
    const now = this.now();
    // A canvas copy is a file, so its title is sanitised before the taken check.
    const named = (t: string) => (of.kind === "canvas" ? canvasName(t) : t);
    const day = now.slice(0, 10);
    let title = named(`${of.title} (conflict ${day})`);
    for (let n = 2; taken(all, title); n += 1) title = named(`${of.title} (conflict ${day} ${n})`);
    const copy: VaultPage =
      of.kind === "canvas"
        ? { id: this.canvasPath(title), title, body: of.body, kind: "canvas", sortOrder: 0, createdAt: now, updatedAt: now }
        : { id: this.newNotePath(all, title), title, body: of.body, sortOrder: of.sortOrder, createdAt: now, updatedAt: now };
    if (of.parentId && of.kind !== "canvas") copy.parentId = of.parentId;
    await this.put(all, copy);
    const from = all.find((f) => f.page.id === of.id)?.path;
    if (from && of.kind !== "canvas") await this.copyInkFolder(from, copy.id);
    return copy.id;
  }

  /** Copies the ink folder of the note at `from` to the one paired by name with the note at `to`; ink pairs by name only. */
  private async copyInkFolder(from: string, to: string): Promise<void> {
    let source: string;
    let dest: string;
    try {
      source = readyCore().inkStrokesDir(from);
      dest = readyCore().inkStrokesDir(to);
    } catch {
      return;
    }
    if ((await this.fs.stat(source))?.kind !== "dir") return;
    await this.fs.mkdirp(dest);
    for (const entry of await this.fs.list(source)) {
      if (entry.kind !== "file") continue;
      const target = `${dest}/${entry.path.slice(entry.path.lastIndexOf("/") + 1)}`;
      if (await this.fs.stat(target)) continue;
      await this.fs.writeFile(target, await this.fs.readFile(entry.path));
    }
  }

  /** Writes `page` over the file `all` read for it; throws ChangedOnDiskError when that file changed since. */
  private async put(all: readonly Found[], page: VaultPage): Promise<void> {
    if (page.kind === "canvas") {
      const found = all.find((f) => f.page.id === page.id);
      if (found && page.title !== found.page.title) throw new VaultPageValidationError("Rename a canvas by renaming its file.");
      const text = lf(page.body);
      if (text === found?.text) return;
      await this.write(found?.path ?? page.id, text, found?.text ?? null);
      this.loaded.set(page.id, text);
      return;
    }
    const core = readyCore();
    if (makesCycle(all, page.id, page.parentId)) {
      throw new Error(`Moving "${page.title}" there would make a parent cycle.`);
    }
    const found = all.find((f) => f.page.id === page.id);
    const path = found?.path ?? this.newNotePath(all, page.title);
    // A new note's id is its path; a minted id the caller holds resolves to it for this session.
    const id = found ? page.id : path;
    if (id !== page.id) aliasItem(this.fs, page.id, id);
    const old = found ? core.readFrontmatter(found.text).frontmatter : {};
    // A legacy file keeps the id it carries; a new note never gets one.
    const stamped = found ? old["weaveforge-id"] !== undefined : false;
    const stamp = stamped ? { "weaveforge-id": page.id, "weaveforge-type": TYPE } : {};
    // A legacy .ink.md stores its ink meta as frontmatter keys and only the text as its body.
    const ink = path.endsWith(INK_SUFFIX) && core.isInkNoteBody(page.body) ? core.readInkNoteBody(page.body) : null;
    const fields: Record<string, unknown> = {
      ...stamp,
      ...old,
      // Unchanged meta keeps the file's own keys, so an unchanged save writes nothing.
      ...(ink && JSON.stringify(ink.meta) !== JSON.stringify(core.readInkNoteMeta(old)) ? core.writeInkNoteMeta(ink.meta) : {}),
      title: page.title,
      parent: parentField(all, old.parent, page.parentId),
      order: page.sortOrder,
      pinned: page.pinned || undefined,
      folder: page.folder || undefined,
      "created-at": page.createdAt,
      "updated-at": page.updatedAt,
    };
    // A .note.md keeps its ink header in ink.json, beside its strokes.
    const noteInk = path.endsWith(SUFFIX) && core.isInkNoteBody(page.body) ? core.readInkNoteBody(page.body) : null;
    const body = lf(ink ? ink.text : noteInk ? noteInk.text : page.body);
    // A file that linked its images relatively keeps its own `../` spelling, so an unchanged save writes nothing.
    const own = toNoteRelativeImages(body, path);
    const linked = found?.hops === undefined ? own : core.toRelativeBlobLinks(own, `${"x/".repeat(found.hops)}f.md`).body;
    const text = core.writeFrontmatter(fields, linked);
    const metaPath = noteInk ? inkMetaPath(path) : null;
    const meta = noteInk && metaPath ? inkMetaText(noteInk.meta) : found?.meta;
    if (metaPath && meta !== found?.meta) {
      await this.fs.mkdirp(metaPath.slice(0, metaPath.lastIndexOf("/")));
      await this.fs.writeFile(metaPath, meta ?? "");
      if ((await this.fs.readText(metaPath)) !== meta) throw new Error(`${metaPath} did not read back as written.`);
    }
    const next = meta === undefined ? { text } : { text, meta };
    if (text !== found?.text) await this.write(path, text, found?.text ?? null);
    this.loaded.set(id, stored(next));
  }

  /** `page` with its id and parent resolved through the session's aliases. */
  private resolved(page: VaultPage): VaultPage {
    const next = { ...page, id: this.key(page.id) };
    if (page.parentId) next.parentId = this.key(page.parentId);
    return next;
  }

  async delete(id: string): Promise<void> {
    // To the trash, like a paper: a note is the user's file and a delete must be undoable.
    // Every file carrying the id goes, a hidden `.ink.md` twin too: a twin left behind would bring the note back.
    id = this.key(id);
    const all = await this.readFiles();
    for (const found of all.filter((f) => f.page.id === id)) {
      await moveToTrash(this.fs, found.path, Date.now());
      await this.trashInkFolder(all, found);
    }
    this.loaded.delete(id);
  }

  /** The note's strokes folder (`foo.note.ink/` by `foo.note.md`) follows it to the trash, unless another note shares it. */
  private async trashInkFolder(all: readonly Found[], note: Found): Promise<void> {
    const dirOf = (path: string) => {
      try {
        return readyCore().inkStrokesDir(path);
      } catch {
        return null;
      }
    };
    const dir = dirOf(note.path);
    if (!dir || all.some((f) => f.page.id !== note.page.id && dirOf(f.path) === dir)) return;
    if ((await this.fs.stat(dir))?.kind !== "dir") return;
    await moveFolderToTrash(this.fs, dir, Date.now());
  }

  private async write(path: string, text: string, expected: string | null): Promise<void> {
    if (!this.fs.writeTextIf) throw new Error(`${path}: this workspace cannot save without overwriting outside edits.`);
    if (!(await this.fs.writeTextIf(path, text, expected))) {
      throw new ChangedOnDiskError(`${path} changed on disk; reload before saving.`);
    }
  }
}

function lf(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** A canvas title as its file name, by the same rule as a note's (no reserved or trailing-dot names). */
function canvasName(title: string): string {
  return readyCore().itemFileName(title);
}

/** True when a note other than `exceptId` has `title`, case and spacing folded. */
function taken(all: readonly Found[], title: string, exceptId?: string): boolean {
  const core = readyCore();
  const key = core.normalizeTitleKey(title);
  return all.some((f) => f.page.id !== exceptId && core.normalizeTitleKey(f.page.title) === key);
}

function withCopies(page: VaultPage, copies: readonly string[]): EditedVaultPage {
  if (copies.length === 0) return page;
  return { ...page, conflictCopyId: copies[copies.length - 1], conflictCopyIds: [...copies] };
}

/** True when giving `id` the parent `parentId` would make it its own ancestor. */
function makesCycle(all: readonly Found[], id: string, parentId: string | undefined): boolean {
  const parents = new Map(all.map((f) => [f.page.id, f.page.parentId]));
  const seen = new Set<string>();
  for (let at = parentId; at !== undefined; at = parents.get(at)) {
    if (at === id) return true;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return false;
}
