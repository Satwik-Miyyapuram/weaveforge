/**
 * Files-only blob store (0.9.7): images and experiment artifacts live as files under
 * `assets/<bucket>/<path>`, with a `.sha256` sidecar. No database row.
 *
 * Layout matches `asset_path` in `crates/wf-core/src/sync/folder_layout.rs`; the
 * `assets` prefix is hard-coded here (`ASSET_DIR`) so no wasm export is needed.
 */
import { BlobNotFoundError, ConflictError, type IBlobFetcher, type IWorkspaceFs } from "@weaveforge/core";
import { moveToTrash } from "@/lib/workspace-trash";
import { conflictCopyPath, dayStamp } from "./conflict-path";
import { tempPathFor } from "@/lib/temp-path";
import { rootOf, type RootLike } from "./file-entity-store";
import { sha256Hex } from "@/lib/hex";

/** `ASSET_DIR` in crates/wf-core/src/sync/folder_layout.rs. */
const ASSET_DIR = "assets";

/** Every bucket and path is one relative name; `.sha256` is reserved for sidecars. */
function assertSafe(bucket: string, path: string): void {
  const unsafe =
    !bucket ||
    !path ||
    bucket.includes("/") ||
    [bucket, path].some((part) => part.includes("..") || part.startsWith("/") || part.includes("\\")) ||
    path.endsWith(".sha256");
  if (unsafe) throw new Error(`Unsafe asset path: ${bucket}/${path}`);
}

/** Writes through a `.part` file and a rename, so a crash never leaves a half-written asset. */
async function writeAtomic(fs: IWorkspaceFs, file: string, data: Uint8Array | string): Promise<void> {
  const part = tempPathFor(file);
  await fs.writeFile(part, data);
  await fs.rename(part, file);
}

/** Sidecar conflict copies live outside assets/, so they never collide with an asset's own name. */
const SIDECAR_CONFLICT_DIR = ".weaveforge/migration-0.9.7/sidecar-conflicts";

/**
 * Writes a sidecar without ever renaming onto an existing one. The same text is already there: nothing to do.
 * Different text keeps the existing sidecar, writes the new text to the first free copy under `conflictBase`,
 * and throws so the row counts as a conflict.
 */
async function putSidecar(fs: IWorkspaceFs, sidecar: string, text: string, conflictBase: string): Promise<void> {
  if (!(await fs.stat(sidecar))) return writeAtomic(fs, sidecar, text);
  if ((await fs.readText(sidecar)) === text) return;
  const day = dayStamp(Date.now());
  for (let n = 0; ; n++) {
    const target = n === 0 ? conflictBase : conflictCopyPath(conflictBase, day, n);
    if (!(await fs.stat(target))) {
      await fs.mkdirp(target.slice(0, target.lastIndexOf("/")));
      await writeAtomic(fs, target, text);
      break;
    }
    if ((await fs.readText(target)) === text) break;
  }
  throw new ConflictError(`conflict: ${sidecar} differs`);
}

/**
 * A server bucket's folder under `assets/` (`BlobScheme::scope` in crates/wf-core/src/sync/blob_links.rs):
 * the upgrade and older desktop copies keep note images in `assets/notes`, not `assets/vault-assets`.
 * Any other bucket keeps its own name.
 */
const BUCKET_SCOPES: Record<string, string> = {
  "vault-assets": "notes",
  "paper-images": "papers",
  "report-images": "report",
};

function assetFile(root: string, bucket: string, path: string): string {
  return `${root ? `${root}/` : ""}${ASSET_DIR}/${BUCKET_SCOPES[bucket] ?? bucket}/${path}`;
}

/** An image's type from its extension, for an asset with no sidecar to say it; "" when unknown. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};
const typeOf = (path: string): string => IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "";

export class FileBlobStore implements IBlobFetcher {
  /** `root` is the project folder `assets/` sits in ("" for the workspace root). */
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly root: RootLike = "",
  ) {}

  async upload(bucket: string, path: string, blob: Blob, contentType?: string): Promise<void> {
    assertSafe(bucket, path);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const type = contentType || blob.type || "application/octet-stream";
    const digest = await sha256Hex(bytes);
    const file = assetFile(rootOf(this.root), bucket, path);
    // Never replace bytes silently: the same path must hold the same content.
    if (await this.fs.stat(file)) {
      if ((await sha256Hex(await this.fs.readFile(file))) !== digest) {
        throw new Error(`${file} already holds different bytes; not overwritten.`);
      }
    } else {
      await this.fs.mkdirp(file.slice(0, file.lastIndexOf("/")));
      await writeAtomic(this.fs, file, bytes);
    }
    await putSidecar(this.fs, `${file}.sha256`, `${digest}\n${type}`, `${SIDECAR_CONFLICT_DIR}/${bucket}/${path}.sha256`);
  }

  /** Moves the bytes and sidecar to `.weaveforge/trash`; nothing is unlinked. */
  async remove(bucket: string, path: string): Promise<void> {
    assertSafe(bucket, path);
    const file = assetFile(rootOf(this.root), bucket, path);
    for (const target of [file, `${file}.sha256`]) {
      if (await this.fs.stat(target)) await moveToTrash(this.fs, target, Date.now());
    }
  }

  /** Local files are not served by signed URLs; read them with `fetchBytes`. */
  async signedUrls(_bucket: string, paths: string[], _ttlSeconds: number): Promise<(string | null)[]> {
    return paths.map(() => null);
  }

  async fetchBytes(bucket: string, path: string): Promise<Uint8Array> {
    return (await this.readVerified(bucket, path)).bytes;
  }

  /** The asset's bytes, checked against its sidecar, and the sidecar's content type. */
  private async readVerified(bucket: string, path: string): Promise<{ bytes: Uint8Array; type: string }> {
    assertSafe(bucket, path);
    const file = assetFile(rootOf(this.root), bucket, path);
    if (!(await this.fs.stat(file))) throw new BlobNotFoundError(bucket, path);
    // Deleted between our look and a read (another window or app): still "not found".
    // A stat that fails too says nothing, so the read's own error is kept.
    const notFoundIfGone = async (error: unknown): Promise<never> => {
      if (await this.isGone(file)) throw new BlobNotFoundError(bucket, path);
      throw error;
    };
    const bytes = await this.fs.readFile(file).catch(notFoundIfGone);
    const sidecar = `${file}.sha256`;
    // The file is the truth: an image synced from git or added by hand has no sidecar and reads as-is.
    if (!(await this.fs.stat(sidecar))) {
      // No sidecar because the whole asset went after the read: "not found", not a bare read.
      if (await this.isGone(file)) throw new BlobNotFoundError(bucket, path);
      return { bytes, type: typeOf(path) };
    }
    const text = await this.fs.readText(sidecar).catch(async (error: unknown) => {
      if (await this.isGone(file)) throw new BlobNotFoundError(bucket, path);
      // The sidecar alone went after the look: read as-is, like a file that never had one.
      if (await this.isGone(sidecar)) return null;
      throw error;
    });
    if (text === null) return { bytes, type: typeOf(path) };
    const [expected = "", type = ""] = text.split("\n");
    if ((await sha256Hex(bytes)) !== expected) {
      // The asset itself went after the read (a remove trashes bytes, then sidecar): "not found".
      if (await this.isGone(file)) throw new BlobNotFoundError(bucket, path);
      throw new Error(`asset checksum mismatch: ${file}`);
    }
    return { bytes, type };
  }

  /** True only when a stat says the file is not there; a failing stat proves nothing. */
  private async isGone(file: string): Promise<boolean> {
    return (await this.fs.stat(file).catch(() => "unknown")) === null;
  }

  async fetchBlob(bucket: string, path: string, fallbackContentType?: string): Promise<Blob> {
    const { bytes, type } = await this.readVerified(bucket, path);
    return new Blob([new Uint8Array(bytes)], { type: type || fallbackContentType || "application/octet-stream" });
  }

  async fetchBlobs(
    bucket: string,
    paths: readonly string[],
    fallbackContentType?: string,
  ): Promise<Map<string, Blob>> {
    const blobs = new Map<string, Blob>();
    if (paths.length === 0) return blobs;
    // Bounded concurrency avoids N sequential IPC + SHA-256 stalls while capping peak buffer RAM.
    const concurrency = Math.min(8, paths.length);
    const results: (Blob | undefined)[] = new Array(paths.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < paths.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await this.fetchBlob(bucket, paths[index]!, fallbackContentType);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    for (let i = 0; i < paths.length; i += 1) {
      blobs.set(paths[i]!, results[i]!);
    }
    return blobs;
  }
}
