/**
 * One entity kind as workspace files (0.9.7 L3). The file format is the Rust codec
 * (`wf_core::entity_codecs`), shared with the upgrade export, so the repos and the
 * export never drift. This class only finds the files and writes them safely.
 *
 * Laws (proved in test/file-entity-store.test.ts):
 * - A saved row reads back unchanged, at the codec's path.
 * - A save keeps the file's path and every key the kind does not own.
 * - A save never overwrites a file changed on disk since it was read; the row then goes to a conflict copy.
 * - A delete moves the file to `.weaveforge/trash/<day>/`; nothing is unlinked.
 * - One bad file (unreadable, newer format) is skipped and reported, never fatal.
 * - A bad file is kept as it is: a save never takes its path or (when its header shows it) its id.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { ConflictError } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { ConflictCopies } from "@/lib/guarded-save";
import { moveToTrash } from "@/lib/workspace-trash";
import { conflictBasePath } from "./conflict-path";
import { aliasItem, forgetItemAlias, itemKey } from "./legacy-item-ids";

/** The kinds the codec knows, by their `weaveforge-type`. */
export type EntityKind = "log_entry" | "experiment" | "report_section" | "reading_list";

/** The project folder the entity folders sit in ("" for the workspace root), asked per call. */
export type ProjectRoot = () => string;

/** A fixed project folder, or one asked per call. */
export type RootLike = string | ProjectRoot;

export const rootOf = (root: RootLike): string => (typeof root === "function" ? root() : root);

/** How many numbered names a save tries when its path is taken. */
const NAME_ATTEMPTS = 1000;

/** The row key a new file is named from (a log entry has no title: its date). */
const TITLE_KEY: Record<EntityKind, string> = {
  log_entry: "entryDate",
  experiment: "name",
  report_section: "title",
  reading_list: "name",
};

/** The kind suffix of a new file's name, as the codec writes it. */
const KIND_SUFFIX: Record<EntityKind, string> = {
  log_entry: "log",
  experiment: "experiment",
  report_section: "report",
  reading_list: "list",
};

/** One file as read: where it is, its text, and the row it holds. */
export interface FoundEntity<T> {
  path: string;
  text: string;
  row: T;
}

/** Writes `text` only if the file still holds `expected` (null: does not exist yet). */
export async function writeIfUnchanged(
  fs: IWorkspaceFs,
  path: string,
  text: string,
  expected: string | null,
): Promise<void> {
  if (!fs.writeTextIf) throw new Error(`${path}: this workspace cannot save without overwriting outside edits.`);
  if (!(await fs.writeTextIf(path, text, expected))) {
    throw new Error(`${path} changed on disk; reload before saving.`);
  }
}

/** A file that could not be read: kept as it is; its id (when its header shows one) is never reused. */
interface HeldFile {
  path: string;
  id: string | null;
}

/** One scan of the entity folder: the readable rows, and the files that could not be read. */
interface Scan<T> {
  found: FoundEntity<T>[];
  held: HeldFile[];
}

export class FileEntityStore<T extends { id: string }> {
  /** Per id, the file text this store last read or wrote: a save expects the file to still hold it. */
  private readonly loaded = new Map<string, string>();
  /** Per id, the conflict copy this store last wrote: a retry reuses it instead of piling up copies. */
  private readonly copies: ConflictCopies;
  /** Per id, the end of the saves/deletes still running: the next op on that id waits for it. */
  private readonly queue = new Map<string, Promise<unknown>>();
  /** Per path, the text last parsed and its row: a rescan parses only files whose text changed. */
  private readonly parsed = new Map<string, { text: string; row: Record<string, unknown> | null }>();
  /** Fast O(1) index from entity id to last-known workspace path; verified on read and refreshed on miss. */
  private readonly idToPath = new Map<string, string>();

  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly root: ProjectRoot,
    private readonly kind: EntityKind,
  ) {
    this.copies = new ConflictCopies(fs);
  }

  /** Every file of this kind under the project's entity folder, sorted by path. */
  async readAll(): Promise<FoundEntity<T>[]> {
    const { found } = await this.scan();
    const seenIds = new Set(found.map((f) => f.row.id));
    for (const id of this.loaded.keys()) if (!seenIds.has(id)) this.loaded.delete(id);
    for (const f of found) this.loaded.set(f.row.id, f.text);
    return found;
  }

  /** Reads the folder. The held list is returned, never kept on the instance, so a concurrent scan cannot clear it. */
  private async scan(): Promise<Scan<T>> {
    const core = readyCore();
    const dir = core.entityDir(this.kind, this.root());
    const held: HeldFile[] = [];
    if (!(await this.fs.stat(dir))) {
      this.parsed.clear();
      return { found: [], held };
    }
    const found: FoundEntity<T>[] = [];
    const paths: string[] = [];
    // A conflict copy is the user's text kept beside the item, never an item of its own (it has no id to tell it apart).
    for await (const entry of this.fs.walk(dir)) {
      if (entry.kind === "file" && entry.path.endsWith(".md") && conflictBasePath(entry.path) === null) paths.push(entry.path);
    }
    // Read together, not one after another: one IPC round trip each held the workspace load.
    const texts = await Promise.allSettled(paths.map((path) => this.fs.readText(path)));
    texts.forEach((read, i) => {
      const path = paths[i]!;
      let row: Record<string, unknown> | null;
      let text = "";
      try {
        if (read.status === "rejected") throw read.reason;
        text = read.value;
        const known = this.parsed.get(path);
        if (known?.text === text) row = known.row;
        else {
          row = core.entityRowFromFile(this.kind, text, path);
          this.parsed.set(path, { text, row });
        }
        // A copy: callers may change the row they get, never the cached one.
        if (row) row = structuredClone(row);
      } catch (error) {
        console.warn(`Skipped ${path}: could not read it.`, error);
        held.push({ path, id: core.entityIdFromText(text) ?? null });
        return;
      }
      if (row) found.push({ path, text, row: row as T });
    });
    const seen = new Set(paths);
    for (const path of this.parsed.keys()) if (!seen.has(path)) this.parsed.delete(path);
    this.idToPath.clear();
    for (const item of found) this.idToPath.set(item.row.id, item.path);
    return { found: found.sort((a, b) => a.path.localeCompare(b.path)), held };
  }

  /**
   * A new file's path: `<name>.<kind>.md` in the entity folder (a log entry's in its `YYYY/MM` folder), then
   * `<name> 2.<kind>.md`… (case-insensitive).
   */
  private async freePath(name: string, taken: Set<string>): Promise<string> {
    const month = this.kind === "log_entry" ? /^(\d{4})-(\d{2})/.exec(name) : null;
    const dir = readyCore().entityDir(this.kind, this.root()) + (month ? `/${month[1]}/${month[2]}` : "");
    for (let n = 1; ; n += 1) {
      const stem = n === 1 ? name : `${name} ${n}`;
      const candidate = `${dir}/${stem}.${KIND_SUFFIX[this.kind]}.md`;
      if (!taken.has(candidate.toLowerCase()) && !(await this.fs.stat(candidate))) return candidate;
      if (n >= NAME_ATTEMPTS) throw new Error(`${name}: no free name; not saved.`);
    }
  }

  async all(): Promise<T[]> {
    return (await this.readAll()).map((f) => f.row);
  }

  /** The id the row is stored under: its path when the caller's id was made up for a new row this session. */
  private key(id: string): string {
    return itemKey(this.fs, id);
  }

  /** O(1) direct read when `idToPath` points at the current file. */
  private async readDirect(
    key: string,
  ): Promise<{ kind: "hit"; entity: FoundEntity<T> } | { kind: "unreadable"; path: string } | { kind: "miss" }> {
    const path = this.idToPath.get(key);
    if (!path) return { kind: "miss" };
    if (!(await this.fs.stat(path))) {
      this.idToPath.delete(key);
      this.parsed.delete(path);
      return { kind: "miss" };
    }
    try {
      const text = await this.fs.readText(path);
      const known = this.parsed.get(path);
      let row: Record<string, unknown> | null;
      if (known?.text === text) row = known.row;
      else {
        row = readyCore().entityRowFromFile(this.kind, text, path);
        this.parsed.set(path, { text, row });
      }
      if (row && row.id === key) {
        return { kind: "hit", entity: { path, text, row: structuredClone(row) as T } };
      }
    } catch (error) {
      console.warn(`Skipped ${path}: could not read it.`, error);
      return { kind: "unreadable", path };
    }
    this.idToPath.delete(key);
    return { kind: "miss" };
  }

  async find(id: string): Promise<FoundEntity<T> | null> {
    const key = this.key(id);
    const direct = await this.readDirect(key);
    if (direct.kind === "hit") {
      this.loaded.set(key, direct.entity.text);
      return direct.entity;
    }
    if (direct.kind === "unreadable") return null;
    return (await this.readAll()).find((f) => f.row.id === key) ?? null;
  }

  async get(id: string): Promise<T | null> {
    return (await this.find(id))?.row ?? null;
  }

  /**
   * True when the row in the file now differs from the row in `loadedText` (what this store last read or
   * wrote). Keys the kind does not own (a hand-added property, screening items) are not the row, so their
   * edits merge and never count.
   */
  private rowChanged(loadedText: string | undefined, found: FoundEntity<T>): boolean {
    if (loadedText === undefined || loadedText === found.text) return false;
    try {
      const before = readyCore().entityRowFromFile(this.kind, loadedText, found.path);
      return JSON.stringify(before) !== JSON.stringify(found.row);
    } catch {
      return true;
    }
  }

  /** A row as the codec writes and reads it back, so two rows compare field by field. */
  private norm(row: Record<string, unknown>): string {
    const core = readyCore();
    const plain = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
    return JSON.stringify(core.entityRowFromFile(this.kind, core.entityFileFromRow(this.kind, null, plain), row.id as string));
  }

  /**
   * True when the file's row is no longer the caller's base. A base with an `id` is a whole row: every field
   * counts. One without is the fields the caller's change was based on (an absent field: `key: undefined`).
   */
  private seenChanged(seen: Partial<T>, found: FoundEntity<T>): boolean {
    const now = found.row as unknown as Record<string, unknown>;
    const base = "id" in seen ? (seen as Record<string, unknown>) : { ...now, ...seen };
    try {
      return this.norm(base) !== this.norm(now);
    } catch {
      return true;
    }
  }

  /**
   * Writes the row to its file (a new one at the codec's path). The row in the file must still be the caller's
   * base (`seen`: the row it read, or the fields its change was based on); without it, the one this store last
   * read or wrote (any read refreshes that, so callers that hold a row for a while should pass `seen`). If
   * another writer changed it, that edit is kept, this row goes to a conflict copy (one per base: a retry
   * updates it), and the save fails with ConflictError until the row is read again. Saves of one id run one
   * after another, so two quick saves never race each other. Resolves to the id the row is stored under: its
   * path when the row is new (a new item's id is its path).
   */
  private enqueue<R>(id: string, fn: () => Promise<R>): Promise<R> {
    const key = this.key(id);
    const priorKey = this.queue.get(key);
    const priorRaw = id !== key ? this.queue.get(id) : undefined;
    const prior =
      priorKey && priorRaw
        ? Promise.all([priorKey, priorRaw]).then(() => undefined)
        : (priorKey ?? priorRaw ?? Promise.resolve());
    const run = prior.then(fn);
    const tail = run.catch(() => undefined);
    this.queue.set(key, tail);
    if (id !== key) this.queue.set(id, tail);
    void tail.then(() => {
      if (this.queue.get(key) === tail) this.queue.delete(key);
      if (id !== key && this.queue.get(id) === tail) this.queue.delete(id);
    });
    return run;
  }

  save(row: T, seen?: Partial<T>): Promise<string> {
    return this.enqueue(row.id, () => this.saveNow(row, seen));
  }

  private async saveNow(row: T, seen?: Partial<T>): Promise<string> {
    const core = readyCore();
    const id = this.key(row.id);
    const loadedText = seen === undefined ? this.loaded.get(id) : undefined;
    // A copy is reused only by a retry from the same base.
    const basis = seen === undefined ? (loadedText ?? "") : JSON.stringify(seen);
    const direct = await this.readDirect(id);
    if (direct.kind === "unreadable") {
      throw new Error(`${direct.path} could not be read; not saved over or duplicated. Fix or move that file first.`);
    }
    let found: FoundEntity<T> | null = direct.kind === "hit" ? direct.entity : null;
    let rows: FoundEntity<T>[] = [];
    let held: HeldFile[] = [];
    if (!found) {
      ({ found: rows, held } = await this.scan());
      found = rows.find((f) => f.row.id === id) ?? null;
      const blocked = held.find((h) => h.id === id || h.path === id);
      if (blocked && !found) {
        throw new Error(`${blocked.path} could not be read; not saved over or duplicated. Fix or move that file first.`);
      }
    }
    const plain: Record<string, unknown> = { ...(JSON.parse(JSON.stringify(row)) as Record<string, unknown>), id };
    if (found) {
      const changed = seen === undefined ? this.rowChanged(loadedText, found) : this.seenChanged(seen, found);
      if (changed) {
        const mine = core.entityFileFromRow(this.kind, loadedText ?? found.text, plain);
        const copy = await this.copies.keep(id, basis, found.path, mine);
        throw new ConflictError(`${found.path} changed on disk; your version was kept in ${copy}. Reload before saving.`);
      }
      const text = core.entityFileFromRow(this.kind, found.text, plain);
      if (!this.fs.writeTextIf) throw new Error(`${found.path}: this workspace cannot save without overwriting outside edits.`);
      if (!(await this.fs.writeTextIf(found.path, text, found.text))) {
        // Another writer got in between the read and the write: their edit stays, this row goes to a copy.
        const copy = await this.copies.keep(id, basis, found.path, text);
        throw new ConflictError(`${found.path} changed on disk; your version was kept in ${copy}. Reload before saving.`);
      }
      this.loaded.set(id, text);
      this.idToPath.set(id, found.path);
      this.parsed.delete(found.path);
      this.copies.forget(id);
      return id;
    }
    const text = core.entityFileFromRow(this.kind, null, plain);
    // No minted id: the file's path is its id, so a new item is named from its title and never takes an id.
    const name = core.itemFileName(String(plain[TITLE_KEY[this.kind]] ?? ""));
    const taken = new Set([...rows.map((f) => f.path), ...held.map((h) => h.path)].map((p) => p.toLowerCase()));
    if (!this.fs.writeTextIf) {
      const path = await this.freePath(name, taken);
      throw new Error(`${path}: this workspace cannot save without overwriting outside edits.`);
    }
    // Retry on concurrent same-title creation so two simultaneous creates claim `<name>` and `<name> 2`.
    let path = "";
    for (let attempt = 0; attempt < NAME_ATTEMPTS; attempt += 1) {
      const candidate = await this.freePath(name, taken);
      if (await this.fs.writeTextIf(candidate, text, null)) {
        path = candidate;
        break;
      }
      taken.add(candidate.toLowerCase());
    }
    if (!path) throw new Error(`${name}: no free name; not saved.`);
    // A made-up id is never written, so the file's id stays its path; lookups by it find the file this session.
    if (row.id !== path) aliasItem(this.fs, row.id, path);
    this.loaded.set(path, text);
    this.idToPath.set(path, path);
    this.parsed.delete(path);
    return path;
  }

  /** Moves the row's file to the trash; a missing id is not an error. */
  delete(id: string): Promise<void> {
    return this.enqueue(id, async () => {
      const key = this.key(id);
      const found = await this.find(id);
      if (found) {
        await moveToTrash(this.fs, found.path, Date.now());
        this.parsed.delete(found.path);
      }
      this.loaded.delete(key);
      this.idToPath.delete(key);
      forgetItemAlias(this.fs, id);
    });
  }
}
