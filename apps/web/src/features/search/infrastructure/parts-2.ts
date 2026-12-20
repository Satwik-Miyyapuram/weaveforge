import { openAppDb, PDF_TEXT_STORE } from "@/lib/cache/parts-1";
import { desktop, type DesktopBridge } from "@/lib/desktop/desktop-bridge";
import { readyCore } from "@/lib/rust-core";
import { warnOnce } from "@/lib/error-report/parts";
import type { PdfIndexSource } from "@weaveforge/wasm";
import type { EmbedRequest, IEmbedder } from "../application/parts";
import {
  DEFAULT_EMBEDDING_MODEL,
  type EmbeddingModelProfile,
  embeddingProfile,
} from "./parts-1";

// --- native-embedder ---
/**
 * `IEmbedder` over the desktop shell's native encoder.
 *
 * The shell runs the model through its own commands, so there is no worker and
 * no weight download here. Same surface as `WorkerEmbedder`, so the search code
 * above does not care which one it got.
 */

export type NativeEmbedBridge = Required<Pick<DesktopBridge, "embedLoad" | "embedTexts">> &
  Pick<DesktopBridge, "onEmbedProgress" | "embedUnload">;

export interface NativeEmbedderOptions {
  /** Model repository id, as for `WorkerEmbedder`. */
  model?: string;
  /** Model files ready so far out of the model's total, for the settings panel. */
  onProgress?(loaded: number, total: number): void;
}

/** The shell's error code when the model was dropped while idle (apps/shell/src/embed.rs `NOT_LOADED_CODE`). */
export const NOT_LOADED_CODE = "NOT_LOADED";

/** The shell's encoder, when this build has one; null in the browser. */
export function nativeEmbedBridge(bridge: DesktopBridge | null = desktop()): NativeEmbedBridge | null {
  return bridge && typeof bridge.embedLoad === "function" && typeof bridge.embedTexts === "function"
    ? (bridge as NativeEmbedBridge)
    : null;
}

/**
 * Embedders holding each model, per bridge: the shell keeps one copy of a model,
 * so it is unloaded only when the last embedder using it is disposed.
 */
const holders = new WeakMap<NativeEmbedBridge, Map<string, number>>();

function holdersOf(bridge: NativeEmbedBridge): Map<string, number> {
  let counts = holders.get(bridge);
  if (!counts) {
    counts = new Map();
    holders.set(bridge, counts);
  }
  return counts;
}

export class NativeEmbedder implements IEmbedder {
  readonly id: string;
  dimensions = 0;
  /** Where "related" starts on this model's cosine scale. */
  readonly minScore: number;
  private readonly profile: EmbeddingModelProfile;
  private ready: Promise<void> | null = null;
  /** Counted in `holders` since the first load and until `dispose`. */
  private held = false;

  constructor(
    private readonly bridge: NativeEmbedBridge,
    private readonly options: NativeEmbedderOptions = {},
  ) {
    this.profile = options.model ? embeddingProfile(options.model) : DEFAULT_EMBEDDING_MODEL;
    this.id = this.profile.id;
    this.minScore = this.profile.minScore;
  }

  /**
   * Load the shell's model once, shared by every caller. A failure clears the
   * promise so the next call retries, as `WorkerEmbedder` does.
   */
  load(): Promise<void> {
    if (this.ready) return this.ready;
    if (!this.held) {
      this.held = true;
      const counts = holdersOf(this.bridge);
      counts.set(this.profile.id, (counts.get(this.profile.id) ?? 0) + 1);
    }
    const ready = this.start();
    this.ready = ready;
    // Clear only our own promise: a later load must not be dropped by an older failure.
    ready.catch(() => {
      if (this.ready === ready) this.ready = null;
    });
    return ready;
  }

  async embed(request: EmbedRequest): Promise<Float32Array[]> {
    if (request.signal?.aborted) throw abortReason(request.signal);
    if (request.texts.length === 0) return [];
    await this.load();
    const rows = await this.embedLoaded([...request.texts], request.kind);
    if (request.signal?.aborted) throw abortReason(request.signal);
    if (rows.length !== request.texts.length)
      throw new Error("The encoder returned the wrong number of vectors.");
    return rows.map((row) => new Float32Array(row));
  }

  /**
   * Release the shell's copy of this model now instead of when it goes idle, once
   * no other embedder of the same model still uses it.
   */
  dispose(): void {
    this.ready = null;
    if (!this.held) return;
    this.held = false;
    const counts = holdersOf(this.bridge);
    const left = (counts.get(this.profile.id) ?? 1) - 1;
    if (left > 0) {
      counts.set(this.profile.id, left);
      return;
    }
    counts.delete(this.profile.id);
    this.bridge.embedUnload?.(this.profile.id).catch(() => {});
  }

  /** Embed, reloading once when the shell dropped the model while it sat idle. */
  private async embedLoaded(texts: string[], kind: EmbedRequest["kind"]): Promise<number[][]> {
    try {
      return await this.bridge.embedTexts(this.profile.id, texts, kind);
    } catch (error) {
      if (!isNotLoaded(error)) throw error;
      this.ready = null;
      await this.load();
      return this.bridge.embedTexts(this.profile.id, texts, kind);
    }
  }

  private async start(): Promise<void> {
    // Subscribed before `embedLoad` so progress from the first file is not lost.
    const unsubscribe = this.bridge.onEmbedProgress?.((loaded, total, model) => {
      if (model === this.profile.id) this.options.onProgress?.(loaded, total);
    });
    try {
      const { dimensions } = await this.bridge.embedLoad(this.profile.id);
      this.dimensions = dimensions;
    } finally {
      unsubscribe?.();
    }
  }
}

function isNotLoaded(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === NOT_LOADED_CODE;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The request was aborted.", "AbortError");
}

// --- pdf-text-store ---
/**
 * Extracted PDF page text, kept so a document stays searchable after the reader
 * is closed.
 *
 * Written only from the reader's existing extraction pass — opening a PDF
 * already parses every page for the in-document search bar, so recording the
 * result costs one IndexedDB write and no fetching. Nothing here ever pulls a
 * PDF on its own; indexing a library the user has not read would mean
 * downloading every file, which is the one part of search that would put real
 * load on blob storage.
 */
/** Key of one paper's text, from the Rust store rules. */
function storeKey(projectId: string | null, paperId: string): string {
  return readyCore().pdfTextStoreOp({ op: "key", projectId, paperId }) as string;
}

/** Every key of one project as an IndexedDB prefix range (Rust builds the bounds). */
function projectRange(projectId: string | null): IDBKeyRange {
  const { lower, upper } = readyCore().pdfTextStoreOp({ op: "range", projectId }) as {
    lower: string;
    upper: string;
  };
  return IDBKeyRange.bound(lower, upper);
}

/** The source trimmed to the storage budget; the Rust rules decide how many pages fit. */
function withinBudget(source: PdfIndexSource): PdfIndexSource {
  const kept = readyCore().pdfTextStoreOp({ op: "budget", pages: source.pages }) as number;
  return kept === source.pages.length ? source : { ...source, pages: source.pages.slice(0, kept) };
}

/** Key of one paper's text hash, stored beside the text inside the project's range. */
function hashKey(projectId: string | null, paperId: string): string {
  return readyCore().pdfTextStoreOp({ op: "hashKey", projectId, paperId }) as string;
}

/** Hash of the title and the page texts that fit the budget; the extraction time is ignored. */
export function pdfTextHash(source: PdfIndexSource): string {
  const { title, pages } = withinBudget(source);
  return readyCore().pdfTextStoreOp({ op: "hash", title, pages }) as string;
}

/**
 * Whether the stored copy already holds this text, so a reopen need not save or
 * reindex it. Reads only the stored hash; a copy saved before hashes existed has
 * none, so it is saved once more.
 */
export async function storedPdfTextMatches(projectId: string | null, source: PdfIndexSource): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    const db = await openAppDb();
    const stored = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(PDF_TEXT_STORE, "readonly").objectStore(PDF_TEXT_STORE).get(hashKey(projectId, source.paperId));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return stored === pdfTextHash(source);
  } catch {
    return false;
  }
}

export async function savePdfText(projectId: string | null, source: PdfIndexSource): Promise<void> {
  if (typeof indexedDB === "undefined" || source.pages.length === 0) return;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PDF_TEXT_STORE, "readwrite");
      const kept = withinBudget(source);
      tx.objectStore(PDF_TEXT_STORE).put(kept, storeKey(projectId, source.paperId));
      tx.objectStore(PDF_TEXT_STORE).put(pdfTextHash(kept), hashKey(projectId, source.paperId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    warnOnce("search", "PDF text was not saved for search.", err);
    /* best-effort: losing this costs searchability, never the reader */
  }
}

/** Every stored document for a project, for the index build. */
export async function loadPdfTexts(projectId: string | null): Promise<PdfIndexSource[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await openAppDb();
    return await new Promise<PdfIndexSource[]>((resolve, reject) => {
      const tx = db.transaction(PDF_TEXT_STORE, "readonly");
      // One request, not a cursor: a reload landing between cursor steps kept
      // the old page alive (memory audit 2026-12-17).
      const req = tx.objectStore(PDF_TEXT_STORE).getAll(projectRange(projectId));
      let out: PdfIndexSource[] = [];
      req.onsuccess = () => {
        // The text hashes share the range; they are strings, the texts are records.
        out = (req.result as unknown[]).filter((value): value is PdfIndexSource => typeof value !== "string");
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return [];
  }
}

/**
 * Which of these papers already have stored text, from the keys alone: a row
 * can be hundreds of KB, and reading every one just to list ids kept whole
 * documents alive across reloads (memory audit 2026-12-17).
 */
export async function storedPdfTextIds(
  projectId: string | null,
  paperIds: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  if (typeof indexedDB === "undefined" || paperIds.length === 0) return found;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PDF_TEXT_STORE, "readonly");
      const store = tx.objectStore(PDF_TEXT_STORE);
      for (const paperId of paperIds) {
        const req = store.getKey(storeKey(projectId, paperId));
        req.onsuccess = () => {
          if (req.result !== undefined) found.add(paperId);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* best-effort: an unknown paper is offered for indexing once more */
  }
  return found;
}

/**
 * Drop stored text for papers that no longer exist.
 *
 * The store is keyed by paper id and nothing deletes from it when a paper is
 * removed, so without this a deleted paper keeps answering searches with page
 * hits that lead nowhere.
 */
export async function removePdfTexts(
  projectId: string | null,
  paperIds: readonly string[],
): Promise<void> {
  if (typeof indexedDB === "undefined" || paperIds.length === 0) return;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PDF_TEXT_STORE, "readwrite");
      const store = tx.objectStore(PDF_TEXT_STORE);
      for (const paperId of paperIds) {
        store.delete(storeKey(projectId, paperId));
        store.delete(hashKey(projectId, paperId));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    warnOnce("search", "Stale PDF text was not removed from search.", err);
    /* best-effort: the index filters these out regardless */
  }
}

/** Cleared on sign-out: this is full document text on a possibly shared device. */
export async function clearPdfTexts(projectId?: string | null): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PDF_TEXT_STORE, "readwrite");
      const store = tx.objectStore(PDF_TEXT_STORE);
      if (projectId === undefined) {
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        return;
      }
      const req = store.openCursor(projectRange(projectId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    warnOnce("search", "PDF text was not cleared from search.", err);
    /* ignore */
  }
}
