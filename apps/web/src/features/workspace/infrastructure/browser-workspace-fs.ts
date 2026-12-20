import { loadCore } from "@/lib/rust-core";
import { type IWorkspaceFs, safeWorkspacePath, walkByList, type WorkspaceStat } from "@weaveforge/core";

/**
 * `IWorkspaceFs` over the File System Access API.
 *
 * Two backings, one implementation, because both hand back the same
 * `FileSystemDirectoryHandle`:
 *
 * - `showDirectoryPicker()` — a real folder the user chose, visible in Finder
 *   or Explorer. This is the one that delivers "a folder you own".
 * - `navigator.storage.getDirectory()` (OPFS) — origin-private storage. Always
 *   available and needs no permission prompt, but invisible outside the
 *   browser, so it is the fallback rather than the default.
 *
 * Every path goes through `safeWorkspacePath`, so traversal fails here as well
 * as in the importer.
 */

/**
 * `entries()` is standard and shipped everywhere the rest of this API is, but
 * the DOM lib in this TypeScript version predates it, so it is declared here
 * rather than loosening the whole handle type to `any`.
 */
type DirHandle = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

/** How many times list() reads a folder whose files vanish while it is listed. */
const LIST_ATTEMPTS = 3;

/** A listed file was gone when read; carries the browser's NotFoundError. */
class VanishedDuringList extends Error {
  constructor(override readonly cause: unknown) {
    super("file vanished while the folder was listed");
  }
}

export class BrowserWorkspaceFs implements IWorkspaceFs {
  constructor(private readonly root: DirHandle) {}

  /** OPFS: always available, invisible to the user's file manager. */
  static async openOpfs(): Promise<BrowserWorkspaceFs> {
    const root = (await navigator.storage.getDirectory()) as DirHandle;
    return new BrowserWorkspaceFs(root);
  }

  /** A folder the user picks. Chromium only; needs a user gesture. */
  static async pickDirectory(): Promise<BrowserWorkspaceFs | null> {
    const picker = (globalThis as { showDirectoryPicker?: (o?: unknown) => Promise<DirHandle> })
      .showDirectoryPicker;
    if (!picker) return null;
    try {
      return new BrowserWorkspaceFs(await picker({ mode: "readwrite" }));
    } catch {
      // The user dismissed the picker; not an error worth surfacing.
      return null;
    }
  }

  static get supportsDirectoryPicker(): boolean {
    return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
  }

  /**
   * The folder handle for `path`, or null when it is absent. Only NotFoundError is absent. A
   * TypeMismatchError (a file sits where a folder is expected) is absent on a read, since no folder
   * is there, but on a create it rethrows so the write reports the clash. Any other refusal rethrows.
   */
  private async dirFor(path: string, create: boolean): Promise<DirHandle | null> {
    const parts = path ? safeWorkspacePath(path).split("/") : [];
    let dir = this.root;
    for (const part of parts) {
      try {
        dir = (await dir.getDirectoryHandle(part, { create })) as DirHandle;
      } catch (error) {
        const name = (error as { name?: unknown } | null)?.name;
        if (name === "NotFoundError" || (name === "TypeMismatchError" && !create)) return null;
        throw error;
      }
    }
    return dir;
  }

  private async fileFor(path: string, create: boolean): Promise<FileSystemFileHandle | null> {
    const [parent, name] = (await loadCore()).splitLeaf(safeWorkspacePath(path));
    const dir = await this.dirFor(parent, create);
    if (!dir) return null;
    try {
      return await dir.getFileHandle(name, { create });
    } catch (error) {
      // On a read, a missing file or a folder that holds this name is absent (the browser throws
      // TypeMismatchError for a folder name). On a create, a clash rethrows so the write reports it.
      // Any other refusal (permission and the like) reaches the caller.
      const errorName = (error as { name?: unknown } | null)?.name;
      if (errorName === "NotFoundError" || (errorName === "TypeMismatchError" && !create)) return null;
      throw error;
    }
  }

  async readFile(path: string): Promise<Uint8Array> {
    const handle = await this.fileFor(path, false);
    if (!handle) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  }

  async readText(path: string): Promise<string> {
    const handle = await this.fileFor(path, false);
    if (!handle) throw new Error(`ENOENT: ${path}`);
    return (await handle.getFile()).text();
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const handle = await this.fileFor(path, true);
    if (!handle) throw new Error(`Cannot write ${path}`);
    const writable = await handle.createWritable();
    try {
      // Copy into a fresh buffer: a Uint8Array view over a larger ArrayBuffer
      // would otherwise write the whole backing store.
      await writable.write(typeof data === "string" ? data : new Uint8Array(data));
    } catch (error) {
      // A failed write (a full disk) must not leave part of the new bytes:
      // abort drops the swap file, so the old bytes stay.
      await writable.abort().catch(() => undefined);
      throw error;
    }
    await writable.close();
  }

  /**
   * Compares the file's text with what the caller read, then writes. Same rule as the
   * desktop adapter's fallback: a missing file reads as null. A Web Lock per path makes
   * the read, compare and write one step across this origin's tabs, so two saves from
   * the same text cannot both win. Without Web Locks it runs unlocked.
   */
  async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    const run = async () => {
      const handle = await this.fileFor(path, false);
      const current = handle ? await (await handle.getFile()).text() : null;
      if (current !== expected) return false;
      await this.writeFile(path, text);
      return true;
    };
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(`weaveforge:workspace-file:${safeWorkspacePath(path)}`, run) : run();
  }

  async remove(path: string, options?: { recursive?: boolean }): Promise<void> {
    const [parent, name] = (await loadCore()).splitLeaf(safeWorkspacePath(path));
    const dir = await this.dirFor(parent, false);
    if (!dir) return;
    try {
      await dir.removeEntry(name, { recursive: options?.recursive ?? false });
    } catch (error) {
      // Only a missing entry is "already gone"; any other refusal is a failed delete.
      if ((error as { name?: unknown } | null)?.name !== "NotFoundError") throw error;
    }
  }

  async mkdirp(path: string): Promise<void> {
    await this.dirFor(path, true);
  }

  /**
   * A listed file that is gone when read (a delete, or a rename's copy-then-delete) restarts the
   * listing instead of being dropped, and one that keeps vanishing fails the list rather than
   * shorten it. Like any folder read, a change that lands where the iterator never looks is not
   * seen; callers read again on the next scan.
   */
  async list(dir: string): Promise<readonly WorkspaceStat[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.listOnce(dir);
      } catch (error) {
        if (!(error instanceof VanishedDuringList) || attempt === LIST_ATTEMPTS) {
          throw error instanceof VanishedDuringList ? error.cause : error;
        }
      }
    }
  }

  private async listOnce(dir: string): Promise<readonly WorkspaceStat[]> {
    const handle = await this.dirFor(dir, false);
    if (!handle) return [];
    const prefix = dir ? `${safeWorkspacePath(dir)}/` : "";
    const out: WorkspaceStat[] = [];
    for await (const [name, entry] of handle.entries()) {
      if (entry.kind === "file") {
        let file: File;
        try {
          file = await (entry as FileSystemFileHandle).getFile();
        } catch (error) {
          if ((error as { name?: unknown } | null)?.name === "NotFoundError") throw new VanishedDuringList(error);
          throw error;
        }
        out.push({
          path: `${prefix}${name}`,
          size: file.size,
          modifiedAt: new Date(file.lastModified).toISOString(),
          kind: "file",
        });
      } else {
        out.push({ path: `${prefix}${name}`, size: 0, modifiedAt: "", kind: "dir" });
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  walk(dir: string): AsyncIterable<WorkspaceStat> {
    return walkByList(this, dir);
  }

  async stat(path: string): Promise<WorkspaceStat | null> {
    const handle = await this.fileFor(path, false);
    if (handle) {
      const file = await handle.getFile();
      return {
        path: safeWorkspacePath(path),
        size: file.size,
        modifiedAt: new Date(file.lastModified).toISOString(),
        kind: "file",
      };
    }
    const dir = await this.dirFor(path, false);
    return dir ? { path: safeWorkspacePath(path), size: 0, modifiedAt: "", kind: "dir" } : null;
  }

  /**
   * No native move in the File System Access API: copy, read the copy back, then delete the source.
   * Like the desktop move, a file at `to` is replaced (temp-file saves rely on it). Web Locks on both
   * paths, taken in name order so two renames cannot deadlock, keep a checked save of either path
   * out of the window between the copy and the delete. A rename onto itself does nothing. A copy that
   * does not read back the same is undone (removed, or the file that was at `to` written back) and the
   * source is kept.
   */
  async rename(from: string, to: string): Promise<void> {
    await this.move(from, to, true);
  }

  /** `rename` that leaves a file at `to` alone; checked under the same locks, so no save slips in between. */
  renameNew(from: string, to: string): Promise<boolean> {
    return this.move(from, to, false);
  }

  private async move(from: string, to: string, replace: boolean): Promise<boolean> {
    const [src, dest] = [safeWorkspacePath(from), safeWorkspacePath(to)];
    if (src === dest) return replace;
    const run = async () => {
      if (!replace && (await this.stat(dest))) return false;
      const bytes = await this.readFile(src);
      const before = (await this.stat(dest))?.kind === "file" ? await this.readFile(dest) : null;
      await this.writeFile(dest, bytes);
      if (!sameBytes(await this.readFile(dest), bytes)) {
        await (before === null ? this.remove(dest) : this.writeFile(dest, before)).catch(() => undefined);
        throw new Error(`${dest}: the copy did not read back the same; ${src} kept.`);
      }
      await this.remove(src);
      return true;
    };
    const locks = globalThis.navigator?.locks;
    if (!locks) return run();
    const [first, second] = [src, dest].sort().map((path) => `weaveforge:workspace-file:${path}`);
    return locks.request(first!, () => locks.request(second!, run));
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
}
