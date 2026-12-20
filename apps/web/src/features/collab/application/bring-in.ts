/**
 * 0.9.12 files sharing: while a note is shared its file stays as it was and
 * everyone edits the shared copy on the relay. "Bring changes in" merges that
 * copy back into the file three ways, the base being the body when sharing
 * started or at the last bring-in (kept per share key in the local folder).
 */
import type { EditVaultPageInput, IWorkspaceFs } from "@weaveforge/core";
import type { MergeBlock } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { localKey, localPath, type ShareHistory, type ShareVersion, type VersionReason } from "./share-history";

export const DIR = ".weaveforge/local/share-base";

/** Clean: the merged body. Conflict: blocks the merge view picks for. */
export type BringIn = { kind: "clean"; text: string } | { kind: "conflict"; blocks: MergeBlock[] };

/** Merges the shared copy into the note. `base` null = shared before bases were kept. */
export function planBringIn(base: string | null, local: string, shared: string): BringIn {
  if (base === null) {
    // Nothing to tell whose edit is whose, so any difference is the user's pick.
    if (local === shared) return { kind: "clean", text: local };
    return { kind: "conflict", blocks: [{ kind: "conflict", mine: local.split("\n"), theirs: shared.split("\n") }] };
  }
  const core = readyCore();
  const blocks = core.mergeBlocks(base, local, shared);
  const text = core.resolveBlocks(blocks, []);
  return text === null ? { kind: "conflict", blocks } : { kind: "clean", text };
}

/** The merge base of each shared note, by share key; 0.9.15: in the note's project's local folder. */
export class ShareBases {
  constructor(
    private readonly fs: IWorkspaceFs,
    /** The project the item is in; "" is the workspace's own local folder. */
    private readonly project: () => Promise<string> = async () => "",
  ) {}

  async read(key: string): Promise<string | null> {
    const at = await this.path(key);
    return (await this.fs.stat(at)) ? this.fs.readText(at) : null;
  }

  async write(key: string, text: string): Promise<void> {
    await this.fs.mkdirp(localPath(await this.project(), DIR));
    await this.fs.writeFile(await this.path(key), text);
  }

  /** Sharing again keeps the relay's copy, so its base stays too. True when it wrote. */
  async keepFirst(key: string, text: string): Promise<boolean> {
    if ((await this.read(key)) !== null) return false;
    await this.write(key, text);
    return true;
  }

  async drop(key: string): Promise<void> {
    const at = await this.path(key);
    if (await this.fs.stat(at)) await this.fs.remove(at);
  }

  private async path(key: string): Promise<string> {
    return localPath(await this.project(), `${DIR}/${localKey(key)}.md`);
  }
}

/** Writes the merged body, then moves the base to the shared text it merged. */
export async function applyBringIn(input: {
  notes: { update(id: string, input: EditVaultPageInput): Promise<unknown> };
  bases: ShareBases;
  noteId: string;
  key: string;
  text: string;
  shared: string;
}): Promise<void> {
  await input.notes.update(input.noteId, { body: input.text });
  await input.bases.write(input.key, input.shared);
}

/** The owner's text for a shared item: a note's body, or a paper's summary (0.9.12). */
export type NoteBodies = {
  getById(id: string): Promise<{ body: string } | null>;
  update(id: string, input: EditVaultPageInput): Promise<unknown>;
};

/** "Bring changes in" for one owned note; the editor passes the shared copy's text. */
export interface NoteBringIn {
  /** Null when the note is not shared. */
  plan(shared: string): Promise<BringIn | null>;
  /** Writes `text` (the merged or picked body) and moves the base to `shared`. */
  apply(text: string, shared: string): Promise<void>;
  /**
   * Stops sharing: deletes the relay copy, then the key and base. The file is not
   * touched; its body now is returned for the editor to go on from.
   */
  stop(): Promise<string>;
  /** Versions of the shared copy, newest first; none when the note is not shared. */
  versions(): Promise<ShareVersion[]>;
  version(id: string): Promise<string | null>;
  /** Keeps `shared` as a version unless the newest one already says it. */
  keep(reason: VersionReason, shared: string): Promise<void>;
  /** Keeps the copy now (`shared`) as a version and returns the text of version `id` to put back. */
  restore(id: string, shared: string): Promise<string>;
}

export function noteBringIn(
  deps: {
    keys: { find(noteId: string): Promise<string | null>; clear(noteId: string): Promise<void> };
    notes: NoteBodies;
    bases: ShareBases;
    history: ShareHistory;
    relay: { unshare(key: string): Promise<unknown> };
  },
  noteId: string,
): NoteBringIn {
  return {
    async plan(shared) {
      const key = await deps.keys.find(noteId);
      if (!key) return null;
      const local = (await deps.notes.getById(noteId))?.body ?? "";
      return planBringIn(await deps.bases.read(key), local, shared);
    },
    async apply(text, shared) {
      const key = await deps.keys.find(noteId);
      if (!key) throw new Error(`${noteId} is not shared`);
      await deps.history.keep(key, "bring-in", shared);
      await applyBringIn({ notes: deps.notes, bases: deps.bases, noteId, key, text, shared });
    },
    async stop() {
      const key = await deps.keys.find(noteId);
      const body = async () => (await deps.notes.getById(noteId))?.body ?? "";
      if (!key) return body();
      // Relay first: if it fails, the key and base stay and stopping can be retried.
      await deps.relay.unshare(key);
      await deps.keys.clear(noteId);
      await deps.bases.drop(key);
      await deps.history.drop(key);
      return body();
    },
    async versions() {
      const key = await deps.keys.find(noteId);
      return key ? deps.history.list(key) : [];
    },
    async version(id) {
      const key = await deps.keys.find(noteId);
      return key ? deps.history.read(key, id) : null;
    },
    async keep(reason, shared) {
      const key = await deps.keys.find(noteId);
      if (key) await deps.history.keep(key, reason, shared);
    },
    async restore(id, shared) {
      const key = await deps.keys.find(noteId);
      if (!key) throw new Error(`${noteId} is not shared`);
      const text = await deps.history.read(key, id);
      if (text === null) throw new Error("That version is no longer kept.");
      await deps.history.keep(key, "restore", shared);
      return text;
    },
  };
}
