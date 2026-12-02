import {
  safeWorkspacePath,
  type IWorkspaceFs,
  type WorkspaceStat,
} from "../../src/workspace/parts-1.js";

/**
 * Map-backed `IWorkspaceFs`. Exists so the serializer and importer can be
 * exercised without a browser, and so a real adapter can be run against the
 * same conformance suite.
 */
export class MemoryWorkspaceFs implements IWorkspaceFs {
  private readonly files = new Map<string, Uint8Array>();
  private readonly dirs = new Set<string>();
  private readonly times = new Map<string, string>();

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  async readFile(path: string): Promise<Uint8Array> {
    const data = this.files.get(safeWorkspacePath(path));
    if (!data) throw new Error(`ENOENT: ${path}`);
    return data;
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readFile(path));
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const safe = safeWorkspacePath(path);
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    this.files.set(safe, bytes);
    this.times.set(safe, this.now());
    const parts = safe.split("/");
    for (let i = 1; i < parts.length; i += 1) this.dirs.add(parts.slice(0, i).join("/"));
  }

  async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    const bytes = this.files.get(safeWorkspacePath(path));
    const current = bytes ? new TextDecoder().decode(bytes) : null;
    if (current !== expected) return false;
    await this.writeFile(path, text);
    return true;
  }

  async remove(path: string, options?: { recursive?: boolean }): Promise<void> {
    const safe = safeWorkspacePath(path);
    const within = (key: string) => key.startsWith(`${safe}/`);
    if (options?.recursive) {
      this.files.delete(safe);
      for (const key of [...this.files.keys()]) {
        if (within(key)) this.files.delete(key);
      }
      for (const key of [...this.dirs]) {
        if (key === safe || within(key)) this.dirs.delete(key);
      }
      return;
    }
    if (this.files.delete(safe)) return;
    // Like rmdir: a folder goes only when it is empty.
    if ([...this.files.keys()].some(within) || [...this.dirs].some(within)) {
      throw new Error(`ENOTEMPTY: ${path}`);
    }
    this.dirs.delete(safe);
  }

  async mkdirp(path: string): Promise<void> {
    const safe = safeWorkspacePath(path);
    const parts = safe.split("/");
    for (let i = 1; i <= parts.length; i += 1) this.dirs.add(parts.slice(0, i).join("/"));
  }

  async list(dir: string): Promise<readonly WorkspaceStat[]> {
    const prefix = dir ? `${safeWorkspacePath(dir)}/` : "";
    const seen = new Map<string, WorkspaceStat>();
    for (const [path, bytes] of this.files) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        seen.set(path, {
          path,
          size: bytes.byteLength,
          modifiedAt: this.times.get(path) ?? this.now(),
          kind: "file",
        });
      } else {
        const dirPath = prefix + rest.slice(0, slash);
        seen.set(dirPath, { path: dirPath, size: 0, modifiedAt: this.now(), kind: "dir" });
      }
    }
    // Folders made by mkdirp with nothing in them, like the desktop listing.
    for (const dirKey of this.dirs) {
      if (!dirKey.startsWith(prefix) || dirKey.length === prefix.length) continue;
      const dirPath = prefix + dirKey.slice(prefix.length).split("/")[0];
      if (!seen.has(dirPath)) {
        seen.set(dirPath, { path: dirPath, size: 0, modifiedAt: this.now(), kind: "dir" });
      }
    }
    return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async *walk(dir: string): AsyncIterable<WorkspaceStat> {
    const prefix = dir ? `${safeWorkspacePath(dir)}/` : "";
    // On the path alone: a bare `.sort()` compares each pair's string form,
    // body and all.
    for (const [path, bytes] of [...this.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!path.startsWith(prefix)) continue;
      yield {
        path,
        size: bytes.byteLength,
        modifiedAt: this.times.get(path) ?? this.now(),
        kind: "file",
      };
    }
  }

  async stat(path: string): Promise<WorkspaceStat | null> {
    const safe = safeWorkspacePath(path);
    const bytes = this.files.get(safe);
    if (bytes) {
      return {
        path: safe,
        size: bytes.byteLength,
        modifiedAt: this.times.get(safe) ?? this.now(),
        kind: "file",
      };
    }
    return this.dirs.has(safe)
      ? { path: safe, size: 0, modifiedAt: this.now(), kind: "dir" }
      : null;
  }

  async rename(from: string, to: string): Promise<void> {
    const source = safeWorkspacePath(from);
    const target = safeWorkspacePath(to);
    const bytes = this.files.get(source);
    if (!bytes) throw new Error(`ENOENT: ${from}`);
    this.files.delete(source);
    await this.writeFile(target, bytes);
  }

  async renameNew(from: string, to: string): Promise<boolean> {
    if (await this.stat(to)) return false;
    await this.rename(from, to);
    return true;
  }

  /** Test helper: the whole tree as a path→text map. */
  toRecord(): Record<string, string> {
    const decoder = new TextDecoder();
    return Object.fromEntries(
      [...this.files.entries()].map(([path, bytes]) => [path, decoder.decode(bytes)]),
    );
  }
}
