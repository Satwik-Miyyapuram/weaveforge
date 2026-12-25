import type { IBlobStore, IBlobFetcher } from "@weaveforge/core";
import { BlobNotFoundError } from "@weaveforge/core";
import { loadCore } from "@/lib/rust-core";

const FETCH_TTL_S = 300;

/**
 * Reads blobs back out of any {@link IBlobStore}, through a signed URL.
 *
 * Writes pass straight through to the inner store; the additions are the read
 * side, which fetches the bytes and wraps them in a Blob whose content type is
 * guessed from the path when the caller does not know it.
 *
 * A store that can already read its own bytes — the local one, whose "signed
 * URL" is a data URL because there is no server to sign anything — is asked
 * directly. Fetching a data URL is a round trip through base64 for nothing,
 * and the desktop shell's content-security policy refuses it outright, which
 * is how every picture in an offline copy came back as a broken image.
 */
export class FetchingBlobStore implements IBlobFetcher {
  private readonly reader: IBlobFetcher | null;

  constructor(private readonly inner: IBlobStore) {
    this.reader = isFetcher(inner) ? inner : null;
  }

  upload(bucket: string, path: string, blob: Blob, contentType?: string): Promise<void> {
    return this.inner.upload(bucket, path, blob, contentType);
  }

  remove(bucket: string, path: string): Promise<void> {
    return this.inner.remove(bucket, path);
  }

  signedUrls(bucket: string, paths: string[], ttlSeconds: number): Promise<(string | null)[]> {
    return this.inner.signedUrls(bucket, paths, ttlSeconds);
  }

  async fetchBytes(bucket: string, path: string): Promise<Uint8Array> {
    if (this.reader) return this.reader.fetchBytes(bucket, path);
    const [url] = await this.inner.signedUrls(bucket, [path], FETCH_TTL_S);
    if (!url) throw new BlobNotFoundError(bucket, path);
    const res = await fetch(url);
    if (res.status === 404) throw new BlobNotFoundError(bucket, path);
    if (!res.ok) throw new Error(`Blob fetch failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async fetchBlob(bucket: string, path: string, fallbackContentType?: string): Promise<Blob> {
    if (this.reader) return this.reader.fetchBlob(bucket, path, fallbackContentType);
    const bytes = await this.fetchBytes(bucket, path);
    const type = fallbackContentType ?? (await loadCore()).guessBlobContentType(path);
    const part: BlobPart =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : bytes.slice();
    return new Blob([part], { type });
  }

  async fetchBlobs(
    bucket: string,
    paths: readonly string[],
    fallbackContentType?: string,
  ): Promise<Map<string, Blob>> {
    if (this.reader) return this.reader.fetchBlobs(bucket, paths, fallbackContentType);
    const out = new Map<string, Blob>();
    if (paths.length === 0) return out;
    const urls = await this.inner.signedUrls(bucket, [...paths], FETCH_TTL_S);
    await Promise.all(
      paths.map(async (path, i) => {
        const url = urls[i];
        if (!url) return;
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const buf = await res.arrayBuffer();
          const type = fallbackContentType ?? (await loadCore()).guessBlobContentType(path);
          out.set(path, new Blob([buf], { type }));
        } catch {
          // skip broken assets
        }
      }),
    );
    return out;
  }
}

function isFetcher(store: IBlobStore): store is IBlobFetcher {
  const candidate = store as Partial<IBlobFetcher>;
  return (
    typeof candidate.fetchBytes === "function" &&
    typeof candidate.fetchBlob === "function" &&
    typeof candidate.fetchBlobs === "function"
  );
}
