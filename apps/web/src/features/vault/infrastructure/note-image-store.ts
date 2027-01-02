/**
 * Folder-mode note pictures: a new one is `image-<n>.<ext>` in its page's ink
 * folder (see note-image-paths.ts). A ref in the older `<user>/<page>/<uuid>`
 * shape, or a page this cannot place, goes to the bucket store as before.
 */
import { BlobNotFoundError, type IWorkspaceFs } from "@weaveforge/core";
import type { IVaultAssetStore } from "@/features/vault/domain/vault-assets";
import { moveToTrash } from "@/lib/workspace-trash";
import { encodeImagePath, nextImageName, noteImageDir, noteImagePathOf } from "./note-image-paths";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};
const typeOf = (path: string) => TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export class NoteImageAssetStore implements IVaultAssetStore {
  /** Per-directory FIFO tail so concurrent uploads never claim the same `image-<n>`. */
  private readonly dirQueue = new Map<string, Promise<void>>();

  constructor(
    /** The open folder; null when none is open, and every picture then goes to the bucket store. */
    private readonly folder: () => IWorkspaceFs | null,
    /** The file that holds page `id` (its path, for a note with no stamped id); null when there is none. */
    private readonly pathOf: (pageId: string) => Promise<string | null>,
    private readonly bucket: IVaultAssetStore,
  ) {}

  async upload(pageId: string, blob: Blob, ext: string): Promise<string> {
    const fs = this.folder();
    const dir = fs ? await this.dirOf(pageId) : null;
    if (!fs || !dir || !/^[A-Za-z0-9]+$/.test(ext)) return this.bucket.upload(pageId, blob, ext);
    return encodeImagePath(await this.writeNext(fs, dir, new Uint8Array(await blob.arrayBuffer()), ext.toLowerCase()));
  }

  /**
   * Moves a picture of page `from` (a draft, whose pictures were staged before its page had a file) into
   * page `to`'s ink folder as its next `image-<n>`, and returns the new ref. Any other ref, or one whose file
   * is gone, is returned as it is.
   */
  async adopt(ref: string, from: string, to: string): Promise<string> {
    const file = noteImagePathOf(ref);
    const fs = this.folder();
    const staged = fs && file ? await this.dirOf(from) : null;
    const dir = staged && file?.startsWith(`${staged}/`) ? await this.dirOf(to) : null;
    if (!fs || !file || !dir || !(await fs.stat(file))) return ref;
    const path = await this.writeNext(fs, dir, await fs.readFile(file), file.slice(file.lastIndexOf(".") + 1));
    await moveToTrash(fs, file, Date.now());
    return encodeImagePath(path);
  }

  private async dirOf(pageId: string): Promise<string | null> {
    return noteImageDir((await this.pathOf(pageId).catch(() => null)) ?? pageId);
  }

  private async writeNext(fs: IWorkspaceFs, dir: string, bytes: Uint8Array, ext: string): Promise<string> {
    const prev = this.dirQueue.get(dir) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.dirQueue.set(dir, tail);
    await prev;
    try {
      await fs.mkdirp(dir);
      const names = (await fs.list(dir)).map((entry) => entry.path.slice(entry.path.lastIndexOf("/") + 1));
      const path = `${dir}/${nextImageName(names, ext)}`;
      await fs.writeFile(path, bytes);
      if (!sameBytes(await fs.readFile(path), bytes)) throw new Error(`${path} did not read back as written.`);
      return path;
    } finally {
      release();
      if (this.dirQueue.get(dir) === tail) this.dirQueue.delete(dir);
    }
  }

  async remove(path: string): Promise<void> {
    const file = noteImagePathOf(path);
    const fs = this.folder();
    if (!file || !fs) return this.bucket.remove(path);
    if (await fs.stat(file)) await moveToTrash(fs, file, Date.now());
  }

  async signedUrls(paths: string[]): Promise<(string | null)[]> {
    const theirs = paths.filter((path) => !noteImagePathOf(path));
    const signed = theirs.length ? await this.bucket.signedUrls(theirs) : [];
    const byPath = new Map(theirs.map((path, i) => [path, signed[i] ?? null]));
    return paths.map((path) => byPath.get(path) ?? null);
  }

  async fetchBlob(path: string): Promise<Blob> {
    const file = noteImagePathOf(path);
    if (!file) return this.bucket.fetchBlob(path);
    const fs = this.folder();
    if (!fs || !(await fs.stat(file))) throw new BlobNotFoundError("note-images", file);
    return new Blob([new Uint8Array(await fs.readFile(file))], { type: typeOf(file) });
  }

  /** A picture that cannot be read is left out, as the bucket store does. */
  async fetchBlobs(paths: readonly string[]): Promise<Map<string, Blob>> {
    const out = new Map<string, Blob>();
    const theirs: string[] = [];
    const local: string[] = [];
    for (const path of paths) {
      if (noteImagePathOf(path)) local.push(path);
      else theirs.push(path);
    }
    if (theirs.length) {
      for (const [path, blob] of await this.bucket.fetchBlobs(theirs)) out.set(path, blob);
    }
    if (local.length) {
      const results = await Promise.all(
        local.map(async (path): Promise<readonly [string, Blob] | null> => {
          try {
            return [path, await this.fetchBlob(path)] as const;
          } catch (error) {
            if (!(error instanceof BlobNotFoundError)) console.warn(`picture ${path} could not be read`, error);
            return null;
          }
        }),
      );
      for (const entry of results) {
        if (entry) out.set(entry[0], entry[1]);
      }
    }
    return out;
  }
}
