/**
 * A note's share key (0.9.8): the relay id of its shared copy, kept in the note's
 * frontmatter as `weaveforge-share` so a rename or a move never breaks the share.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey, newShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import type { NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { writeIfUnchanged } from "./file-entity-store";
import { frontmatterString, setFrontmatterKeys } from "./member-frontmatter";

const KEY = "weaveforge-share";

export class FileNoteShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly notes: { pathOf(id: string): Promise<string | null> },
    private readonly random: () => string = newShareKey,
  ) {}

  async find(noteId: string): Promise<string | null> {
    const path = await this.notes.pathOf(noteId);
    return path ? frontmatterString(await this.fs.readText(path), KEY) : null;
  }

  async ensure(noteId: string): Promise<string> {
    const path = await this.notes.pathOf(noteId);
    if (!path) throw new Error(`Note ${noteId} not found.`);
    const text = await this.fs.readText(path);
    const existing = frontmatterString(text, KEY);
    if (existing !== null) {
      if (!isShareKey(existing)) throw new Error(`${path}: "${existing}" is not a share key.`);
      return existing;
    }
    const key = this.random();
    const next = setFrontmatterKeys(text, { [KEY]: key });
    if (next === text) throw new Error(`${path} has no frontmatter to hold its share key.`);
    await writeIfUnchanged(this.fs, path, next, text);
    return key;
  }

  async clear(noteId: string): Promise<void> {
    const path = await this.notes.pathOf(noteId);
    if (!path) return;
    const text = await this.fs.readText(path);
    if (frontmatterString(text, KEY) === null) return;
    await writeIfUnchanged(this.fs, path, setFrontmatterKeys(text, { [KEY]: null }), text);
  }
}
