import { type IWorkspaceFs, safeWorkspacePath, walkByList, type WorkspaceStat } from "@weaveforge/core";
import { moveOwnWrite, recordOwnWrite } from "@/backend/providers/files/own-writes";
import {
  cachedList,
  cachedStat,
  cachedText,
  forgetAll,
  forgetVaultPaths,
  watchVault,
} from "./vault-read-cache";

/**
 * The desktop bridge's folder calls, wearing the workspace port's face.
 *
 * `BrowserWorkspaceFs` beside this one covers File System Access and OPFS, and
 * everything above the port -- the mirror, the importer, the git adapter --
 * already works against either. This adds the third backing: a real directory
 * on disk, reached through the desktop shell, which is the only one of the
 * three another editor can also open.
 *
 * Two methods have no channel behind them and are satisfied here instead.
 * `mkdirp` is a no-op because a write creates its parents on the far side, and
 * a channel that makes empty directories is a channel that can litter a folder
 * with them. `rename` is the shell's native move when it has one, and a copy and
 * a delete otherwise.
 */

export interface VaultFileBridge {
  readVaultFile(path: string): Promise<string | null>;
  writeVaultFile(path: string, contents: string): Promise<void>;
  /** Absent on shells without the checked write (Electron). */
  writeVaultFileIf?(path: string, contents: string, expected: string | null): Promise<boolean>;
  readVaultBytes(path: string): Promise<Uint8Array | null>;
  writeVaultBytes(path: string, bytes: Uint8Array): Promise<void>;
  listVaultFiles(path?: string): Promise<
    readonly { path: string; kind: "file" | "dir"; size: number; modifiedAt: string }[]
  >;
  statVaultFile(path: string): Promise<
    { path: string; kind: "file" | "dir"; size: number; modifiedAt: string } | null
  >;
  removeVaultFile(path: string): Promise<void>;
  /** A native move that replaces a file at `to`; absent on shells without it (Electron). */
  renameVaultFile?(from: string, to: string): Promise<void>;
  /** A native move that never replaces; false = something is at `to`. Absent on shells without it. */
  renameVaultFileNew?(from: string, to: string): Promise<boolean>;
  /** The shell's folder watcher; absent on shells without one, so reads are never cached. */
  onVaultChange?(cb: (paths: string[]) => void): () => void;
  /** Fires when the watcher stops; cached reads are dropped and no longer kept. */
  onVaultWatchLost?(cb: (reason: string) => void): () => void;
}

export class DesktopWorkspaceFs implements IWorkspaceFs {
  constructor(private readonly bridge: VaultFileBridge) {
    // A new instance means a (re)connected folder, whose paths may name other files.
    forgetAll();
    watchVault(bridge);
  }

  async readText(path: string): Promise<string> {
    const at = safeWorkspacePath(path);
    const contents = await cachedText(at, () => this.bridge.readVaultFile(at));
    // The port's contract is that a missing file throws; the bridge answers
    // null so that asking about one is not an error in itself.
    if (contents === null) throw new Error(`ENOENT: ${path}`);
    return contents;
  }

  async readFile(path: string): Promise<Uint8Array> {
    const bytes = await this.bridge.readVaultBytes(safeWorkspacePath(path));
    if (bytes === null) throw new Error(`ENOENT: ${path}`);
    return bytes;
  }

  // Bytes and text take different channels: a PDF put through the text one
  // would be decoded as UTF-8 on the way and would not be the same file.
  // Each write is remembered (own-writes) so the folder watcher can tell its echo from an outside edit.
  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const at = safeWorkspacePath(path);
    if (typeof data === "string") await this.bridge.writeVaultFile(at, data);
    else await this.bridge.writeVaultBytes(at, data);
    forgetVaultPaths([at]);
    recordOwnWrite(at, data);
  }

  // The compare happens in the shell, next to the disk, so the window an
  // outside edit can slip through is the shell's, not a round trip's.
  async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    const at = safeWorkspacePath(path);
    const wrote = this.bridge.writeVaultFileIf
      ? await this.bridge.writeVaultFileIf(at, text, expected)
      : (await this.bridge.readVaultFile(at)) === expected && (await this.bridge.writeVaultFile(at, text), true);
    // Dropped either way: a write changed the text, and a refused one means what we had cached was stale.
    forgetVaultPaths([at]);
    if (wrote) recordOwnWrite(at, text);
    return wrote;
  }

  // The shell's remove takes only files and empty folders, so a recursive one empties the folder first.
  async remove(path: string, options?: { recursive?: boolean }): Promise<void> {
    const at = safeWorkspacePath(path);
    if (options?.recursive && (await this.bridge.statVaultFile(at))?.kind === "dir") {
      for (const entry of await this.bridge.listVaultFiles(at)) await this.remove(entry.path, options);
    }
    await this.bridge.removeVaultFile(at);
    forgetVaultPaths([at]);
  }

  async mkdirp(_path: string): Promise<void> {
    // Writes create their parents; nothing else needs a directory to exist.
  }

  async list(dir: string): Promise<readonly WorkspaceStat[]> {
    const at = dir === "" || dir === "." ? "" : safeWorkspacePath(dir);
    return cachedList(at, () => this.bridge.listVaultFiles(at));
  }

  walk(dir: string): AsyncIterable<WorkspaceStat> {
    return walkByList(this, dir);
  }

  async stat(path: string): Promise<WorkspaceStat | null> {
    // The bridge answers null for a missing file. Anything it throws (no folder
    // open, permission denied) is a failure, not "absent": callers that read
    // null as absent go on to write or delete.
    const at = safeWorkspacePath(path);
    return cachedStat(at, () => this.bridge.statVaultFile(at));
  }

  async rename(from: string, to: string): Promise<void> {
    const [src, dest] = [safeWorkspacePath(from), safeWorkspacePath(to)];
    // One move on disk: no crash window with the file in both places, and no
    // whole-file load into the webview.
    if (this.bridge.renameVaultFile) {
      await this.bridge.renameVaultFile(src, dest);
      forgetVaultPaths([src, dest]);
      moveOwnWrite(src, dest);
      return;
    }
    // Bytes, not text: a text round trip mangles anything that is not UTF-8.
    await this.writeFile(to, await this.readFile(from));
    await this.remove(from);
  }

  async renameNew(from: string, to: string): Promise<boolean> {
    const [src, dest] = [safeWorkspacePath(from), safeWorkspacePath(to)];
    if (!this.bridge.renameVaultFileNew) {
      if (await this.stat(dest)) return false;
      await this.rename(src, dest);
      return true;
    }
    const moved = await this.bridge.renameVaultFileNew(src, dest);
    forgetVaultPaths([src, dest]);
    if (moved) moveOwnWrite(src, dest);
    return moved;
  }
}
