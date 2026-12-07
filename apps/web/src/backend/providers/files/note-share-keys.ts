/**
 * A note's share key (0.9.8): the relay id of its shared copy. Kept in the local map
 * `.weaveforge/local/share-keys.json` (path -> key), so sharing never writes the note
 * file. A legacy `weaveforge-share` frontmatter line is read but never written.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey, newShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import type { NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import { frontmatterString } from "./member-frontmatter";

const KEY = "weaveforge-share";
const MAP = ".weaveforge/local/share-keys.json";

export class FileNoteShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly notes: { pathOf(id: string): Promise<string | null> },
    private readonly random: () => string = newShareKey,
  ) {}

  async find(noteId: string): Promise<string | null> {
    const path = await this.notes.pathOf(noteId);
    if (!path) return null;
    const mapped = await this.mapped(path);
    if (mapped !== undefined) return mapped;
    return frontmatterString(await this.fs.readText(path), KEY);
  }

  async ensure(noteId: string): Promise<string> {
    const path = await this.notes.pathOf(noteId);
    if (!path) throw new Error(`Note ${noteId} not found.`);
    const mapped = await this.mapped(path);
    const existing = mapped !== undefined ? mapped : frontmatterString(await this.fs.readText(path), KEY);
    if (existing !== null) {
      if (!isShareKey(existing)) throw new Error(`${path}: "${existing}" is not a share key.`);
      return existing;
    }
    const key = this.random();
    await changeJsonRows(this.fs, MAP, (rows) => [...withoutPath(rows, path), { path, shareKey: key }]);
    return key;
  }

  async clear(noteId: string): Promise<void> {
    const path = await this.notes.pathOf(noteId);
    if (!path) return;
    const mapped = await this.mapped(path);
    if (mapped === null) return;
    const legacy = frontmatterString(await this.fs.readText(path), KEY);
    if (mapped === undefined && legacy === null) return;
    // A legacy line cannot be removed from the note, so a null entry hides it instead.
    const hide = legacy !== null;
    await changeJsonRows(this.fs, MAP, (rows) => {
      const rest = withoutPath(rows, path);
      return hide ? [...rest, { path, shareKey: null }] : rest;
    });
  }

  /** Moves the entry when a note is renamed; its share follows the note. */
  async move(oldPath: string, newPath: string): Promise<void> {
    await moveNoteShareKeys(this.fs, oldPath, newPath);
  }

  /** The map's entry: a key, null (hidden by unshare), or undefined (no entry). */
  private async mapped(path: string): Promise<string | null | undefined> {
    const { rows } = await readJsonRows(this.fs, MAP);
    const row = rows.find((r) => r.path === path);
    if (!row) return undefined;
    return typeof row.shareKey === "string" ? row.shareKey : null;
  }
}

/** Moves the entries of a moved note or folder (a project rename), so their shares follow. */
export async function moveNoteShareKeys(fs: IWorkspaceFs, from: string, to: string): Promise<void> {
  const moved = (path: unknown) => typeof path === "string" && (path === from || path.startsWith(`${from}/`));
  const { rows } = await readJsonRows(fs, MAP);
  if (!rows.some((row) => moved(row.path))) return;
  await changeJsonRows(fs, MAP, (all) =>
    all.map((row) => (moved(row.path) ? { ...row, path: to + (row.path as string).slice(from.length) } : row)),
  );
}

function withoutPath(rows: JsonRow[], path: string): JsonRow[] {
  return rows.filter((row) => row.path !== path);
}
