/**
 * A note's share key (0.9.8): the relay id of its shared copy. Kept in its project's local map
 * `<project>/.weaveforge/local/share-keys.json` (path in the project -> key, 0.9.15), so sharing
 * never writes the note file. A legacy `weaveforge-share` frontmatter line is read but never written.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey, newShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import type { NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import { frontmatterString } from "./member-frontmatter";
import { localMapOf, moveRows, moveShareFiles, NOTE_SHARE_KEYS, noteSlot } from "./project-local-maps";

const KEY = "weaveforge-share";

export class FileNoteShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly notes: { pathOf(id: string): Promise<string | null> },
    private readonly random: () => string = newShareKey,
    /** Awaited first: moves the 0.9.14 workspace map into the project maps. */
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async find(noteId: string): Promise<string | null> {
    await this.ready();
    const path = await this.notes.pathOf(noteId);
    if (!path) return null;
    const mapped = await this.mapped(path);
    if (mapped !== undefined) return mapped;
    return frontmatterString(await this.fs.readText(path), KEY);
  }

  async ensure(noteId: string): Promise<string> {
    await this.ready();
    const path = await this.notes.pathOf(noteId);
    if (!path) throw new Error(`Note ${noteId} not found.`);
    const mapped = await this.mapped(path);
    const existing = mapped !== undefined ? mapped : frontmatterString(await this.fs.readText(path), KEY);
    if (existing !== null) {
      if (!isShareKey(existing)) throw new Error(`${path}: "${existing}" is not a share key.`);
      return existing;
    }
    const key = this.random();
    const slot = noteSlot(path);
    await changeJsonRows(this.fs, slot.map, (rows) => [...withoutPath(rows, slot.key), { path: slot.key, shareKey: key }]);
    return key;
  }

  async clear(noteId: string): Promise<void> {
    await this.ready();
    const path = await this.notes.pathOf(noteId);
    if (!path) return;
    const mapped = await this.mapped(path);
    if (mapped === null) return;
    const legacy = frontmatterString(await this.fs.readText(path), KEY);
    if (mapped === undefined && legacy === null) return;
    // A legacy line cannot be removed from the note, so a null entry hides it instead.
    const hide = legacy !== null;
    const slot = noteSlot(path);
    await changeJsonRows(this.fs, slot.map, (rows) => {
      const rest = withoutPath(rows, slot.key);
      return hide ? [...rest, { path: slot.key, shareKey: null }] : rest;
    });
  }

  /** Moves the entry when a note is renamed; its share follows the note. */
  async move(oldPath: string, newPath: string): Promise<void> {
    await this.ready();
    await moveNoteShareKeys(this.fs, oldPath, newPath);
  }

  /** The map's entry: a key, null (hidden by unshare), or undefined (no entry). */
  private async mapped(path: string): Promise<string | null | undefined> {
    const slot = noteSlot(path);
    const { rows } = await readJsonRows(this.fs, slot.map);
    const row = rows.find((r) => r.path === slot.key);
    if (!row) return undefined;
    return typeof row.shareKey === "string" ? row.shareKey : null;
  }
}

/**
 * Moves the entries of a moved note or folder, so their shares follow. A project's own map moves
 * with its folder; rows still in the 0.9.14 workspace map (whole paths) are moved there.
 */
export async function moveNoteShareKeys(fs: IWorkspaceFs, from: string, to: string): Promise<void> {
  const workspace = localMapOf("", NOTE_SHARE_KEYS);
  await moveRows(fs, { map: workspace, key: from }, { map: workspace, key: to });
  if (!from.includes("/")) return;
  // A note or folder moved to another project takes its bring-in bases and copy history along.
  const taken = await moveRows(fs, noteSlot(from), noteSlot(to));
  const keys = taken.flatMap((row) => (typeof row.shareKey === "string" ? [row.shareKey] : []));
  if (keys.length > 0) await moveShareFiles(fs, projectOf(from), projectOf(to), keys);
}

function projectOf(path: string): string {
  const slash = path.indexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

function withoutPath(rows: JsonRow[], path: string): JsonRow[] {
  return rows.filter((row) => row.path !== path);
}
