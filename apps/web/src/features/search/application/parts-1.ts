import { getContainer } from "@/bootstrap";
import {
  getReaderPdfByteCache,
  pdfBytesForSource,
  resolvePaperPdfSourceForReader,
} from "@/features/reader/application/parts-3";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { registerSessionReset } from "@/lib/cache/parts";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { readyCore, typedCore } from "@/lib/rust-core";
import { readStored, readStoredJson, writeStored, writeStoredJson } from "@/lib/safe-storage";
import {
  errorMessage,
  type IModelConversation,
  type IWorkspaceFs,
  type Paper,
  type SearchHit,
} from "@weaveforge/core";
import type { DocumentPageText, PaperHtmlPage, PdfIndexSource } from "@weaveforge/wasm";
import { loadPdfTexts, removePdfTexts, savePdfText } from "../infrastructure/parts-2";
import { folderCacheDir } from "../infrastructure/vector-store";

// --- ask-library ---
/**
 * Ask your library: hybrid search finds the passages, the user's own model
 * answers from them alone and cites them as [n]. The passages are the user's
 * documents, so they go to the model fenced as untrusted data.
 */
export interface CitedSource {
  n: number;
  hit: SearchHit;
}

export interface AskResult {
  answer: string;
  /** The sources the answer cites, by their [n], in the order it first cites them. */
  sources: readonly CitedSource[];
}

export async function askLibrary(input: {
  question: string;
  search: (query: string) => Promise<readonly SearchHit[]>;
  model: IModelConversation;
  nonce?: string;
}): Promise<AskResult> {
  const hits = await input.search(input.question);
  if (hits.length === 0) return { answer: "Nothing in your library matches that question.", sources: [] };
  const request = readyCore().buildAskRequest(input.question, hits, input.nonce ?? typedCore().contextNonce());
  const { text } = await input.model.complete(request);
  return { answer: text, sources: readyCore().citedSources(text, hits) };
}

// --- pdf-text-folder ---
/**
 * A copy of the extracted PDF text in the workspace folder, which outlives IndexedDB (cleared on
 * sign-out). IndexedDB stays the working copy the index worker reads; every save and delete goes to
 * both, and each build restores what only the folder holds. One JSON file per paper, atomic write.
 */

const folderDir = (projectId: string | null) => `${folderCacheDir()}/pdf-text/${projectId ?? "-"}`;
const folderFile = (projectId: string | null, paperId: string) =>
  `${folderDir(projectId)}/${encodeURIComponent(paperId)}.json`;

async function writeToFolder(
  projectId: string | null,
  source: PdfIndexSource,
  fs: IWorkspaceFs | null = activeWorkspaceFs(),
): Promise<void> {
  if (!fs) return;
  try {
    await fs.mkdirp(folderDir(projectId));
    await fs.writeFile(folderFile(projectId, source.paperId), JSON.stringify(source));
  } catch {
    /* best-effort: IndexedDB still has it */
  }
}

/** Paper ids the folder holds, from the file names alone (`folderFile`). */
async function folderPaperIds(fs: IWorkspaceFs, projectId: string | null): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  let entries;
  try {
    entries = await fs.list(folderDir(projectId));
  } catch {
    return ids;
  }
  for (const entry of entries) {
    if (entry.kind !== "file" || !entry.path.endsWith(".json")) continue;
    const name = entry.path.slice(entry.path.lastIndexOf("/") + 1, -".json".length);
    try {
      ids.set(decodeURIComponent(name), entry.path);
    } catch {
      /* not a name this module wrote */
    }
  }
  return ids;
}

async function readFolderFile(fs: IWorkspaceFs, path: string): Promise<PdfIndexSource | null> {
  try {
    const parsed = JSON.parse(await fs.readText(path)) as PdfIndexSource;
    return parsed?.paperId && Array.isArray(parsed.pages) ? parsed : null;
  } catch {
    return null; // one unreadable file costs one paper, not the rest
  }
}

/** Save to IndexedDB and the folder. */
export async function savePdfTextDurably(projectId: string | null, source: PdfIndexSource): Promise<void> {
  if (source.pages.length === 0) return;
  await Promise.all([savePdfText(projectId, source), writeToFolder(projectId, source)]);
}

/** Delete from IndexedDB and the folder. */
export async function removePdfTextsDurably(projectId: string | null, paperIds: readonly string[]): Promise<void> {
  await removePdfTexts(projectId, paperIds);
  const fs = activeWorkspaceFs();
  if (!fs) return;
  for (const paperId of paperIds) {
    try {
      if (await fs.stat(folderFile(projectId, paperId))) await fs.remove(folderFile(projectId, paperId));
    } catch {
      /* already gone */
    }
  }
}

/**
 * Bring the two copies level before a build: text only the folder has goes
 * back into IndexedDB (after a sign-out or a fresh install), text only
 * IndexedDB has goes into the folder (papers read before this copy existed).
 */
export async function reconcilePdfTextFolder(
  projectId: string | null,
  { fs = activeWorkspaceFs(), load = loadPdfTexts, save = savePdfText } = {},
): Promise<void> {
  if (!fs) return;
  const [own, folder] = await Promise.all([load(projectId), folderPaperIds(fs, projectId)]);
  const ownIds = new Set(own.map((source) => source.paperId));
  // Only the files IndexedDB lacks are read; the names say which those are.
  for (const [paperId, path] of folder) {
    if (ownIds.has(paperId)) continue;
    const source = await readFolderFile(fs, path);
    if (source) await save(projectId, source);
  }
  for (const source of own) if (!folder.has(source.paperId)) await writeToFolder(projectId, source, fs);
}

// --- index-library-pdfs ---
/**
 * Index every PDF in the library, including ones never opened. The one part of search with a server
 * cost (each unread PDF is a download), so it runs on its own only where switched on
 * (`auto-index-library.ts`). Parsing and storage are local.
 */

export interface LibraryIndexProgress {
  done: number;
  total: number;
  /** Title currently being read, for the progress line. */
  current?: string;
  indexed: number;
  skipped: number;
  failed: number;
}

export interface LibraryIndexResult {
  indexed: number;
  skipped: number;
  failed: number;
  /** Titles that could not be read, so the user can see what was missed. */
  failures: string[];
  /** Why each one failed, by title: CORS, 403, 404 and empty text need different answers. */
  reasons: Record<string, string>;
  /** Ids of the papers skipped or failed; titles can repeat, ids cannot. */
  unreadIds: string[];
}

/** Papers with a PDF that is not already indexed. */
export async function papersNeedingIndex(): Promise<Paper[]> {
  const container = getContainer();
  const snapshot = await container.workspace.snapshot();
  const { storedPdfTextIds } = await import("../infrastructure/parts-2");
  // Whether a paper can be read, asked of the thing that does the reading (not `pdfPath`, which nothing writes).
  const readable = snapshot.papers.filter(
    (paper) => readyCore().resolvePaperPdfUrl({ url: paper.url, arxivId: paper.arxivId }) !== null,
  );
  const already = await storedPdfTextIds(
    container.projects.context.projectId,
    readable.map((paper) => paper.id),
  );
  return readable.filter((paper) => !already.has(paper.id));
}

/**
 * Index a paper kept as a web page, the way a PDF's text is indexed: the
 * page's text becomes one "page" of the paper, saved beside the PDF texts and
 * added to the live index. Returns false when the page has no text.
 */
export async function indexPaperHtmlPage(page: PaperHtmlPage, title?: string): Promise<boolean> {
  const { paperHtmlText } = await import("@/features/reader/infrastructure/sanitize-paper-html");
  const text = paperHtmlText(page.html);
  if (!text) return false;
  const container = getContainer();
  const source = {
    paperId: page.paperId,
    title: title ?? page.title,
    pages: [{ pageIndex: 0, text }],
    extractedAt: new Date().toISOString(),
  };
  await savePdfTextDurably(container.projects.context.projectId, source);
  container.search.indexPdf(source);
  return true;
}

async function keptHtmlPage(paperId: string): Promise<PaperHtmlPage | null> {
  const { paperHtmlStore } = await import("@/features/reader/infrastructure/paper-html-store");
  return (await paperHtmlStore()?.get(paperId)) ?? null;
}

async function extractPages(bytes: ArrayBuffer): Promise<DocumentPageText[]> {
  const { readWithPdfium } = await import("@/lib/pdfium");
  const pages = await readWithPdfium(new Uint8Array(bytes), (doc) =>
    Array.from({ length: doc.pageCount() }, (_, pageIndex) => ({ pageIndex, text: doc.pageText(pageIndex) })),
  );
  if (!pages) throw new Error("PDFium could not read the file");
  return pages;
}

/**
 * Courtesy pause between fetches: open-access hosts (arXiv asks for it) rate-limit tight loops.
 * Skipped when the copy is already in the local cache.
 */
const FETCH_DELAY_MS = 3_000;

/**
 * Flush and recreate the PDFium WASM instance after this many extracted PDFs:
 * avoids 100x WASM fetches/compiles while bounding PDFium's non-shrinking linear memory.
 */
const PDFIUM_BATCH_SIZE = 15;

/**
 * Read and index the given papers, one at a time: parallel downloads would spike memory and burst
 * the hosts. A failure is recorded and skipped, never aborting the run.
 */
export async function indexLibraryPdfs(
  papers: readonly Paper[],
  options: {
    onProgress?(progress: LibraryIndexProgress): void;
    signal?: AbortSignal;
  } = {},
): Promise<LibraryIndexResult> {
  const container = getContainer();
  const projectId = container.projects.context.projectId;
  const { retainPdfium } = await import("@/lib/pdfium");

  let indexed = 0;
  let skipped = 0;
  let failed = 0;
  let extractedInBatch = 0;
  const failures: string[] = [];
  const reasons: Record<string, string> = {};
  const unreadIds: string[] = [];

  const report = (done: number, current?: string) =>
    options.onProgress?.({ done, total: papers.length, current, indexed, skipped, failed });

  report(0);

  let releasePdfium: (() => void) | null = papers.length > 0 ? retainPdfium() : null;
  try {
    for (const [position, paper] of papers.entries()) {
      if (options.signal?.aborted) break;
      report(position, paper.title);

      let revoke: string | undefined;
      try {
        // The same source ladder the reader uses, so a cached copy is reused and
        // the resolution rules stay in one place. `seedCache: false` prevents a
        // duplicate un-awaited download alongside `pdfBytesForSource` below.
        const resolution = await resolvePaperPdfSourceForReader(
          {
            id: paper.id,
            url: paper.url,
            arxivId: paper.arxivId,
            doi: paper.doi,
            pdfPath: paper.pdfPath,
            metadata: paper.metadata,
          },
          { seedCache: false },
        );
        if (!resolution.ok) {
          // No PDF, but the full text may be kept as a web page.
          const page = await keptHtmlPage(paper.id).catch(() => null);
          if (page && (await indexPaperHtmlPage(page, paper.title))) {
            indexed += 1;
            continue;
          }
          skipped += 1;
          unreadIds.push(paper.id);
          reasons[paper.title] = `no readable source (${resolution.reason ?? "unknown"})`;
          continue;
        }
        revoke = "revokeUrl" in resolution ? resolution.revokeUrl : undefined;

        // A cache hit is served from this device; anything else is somebody
        // else's server, and gets the courtesy delay before it is asked again.
        const fromCache = resolution.resolverId === "browser-cache";
        if (readyCore().courtesyPauseDue(fromCache, indexed, failed)) await abortableDelay(FETCH_DELAY_MS, options.signal);
        if (options.signal?.aborted) break;

        const bytes = await pdfBytesForSource(resolution.hit.url);
        /*
         * Both places a resolved PDF can live: a remote URL (through the proxy, since CORS blocks the
         * publisher) or `cache://<uuid>` bytes already on this device, which `fetch` cannot read.
         * `pdfBytesForSource` is the single door for both; the message names the source.
         */
        if (!bytes) throw new Error(`${readyCore().hostOf(resolution.hit.url)} did not send the file`);

        // Seed the byte cache using the already-downloaded buffer (zero extra network fetch).
        if (!fromCache && readyCore().isRemotePdfUrl(resolution.hit.url)) {
          const cache = getReaderPdfByteCache();
          if (cache) {
            await cache.set(paper.id, bytes).catch(() => {});
          }
        }

        const pages = await extractPages(bytes);
        extractedInBatch += 1;
        if (extractedInBatch >= PDFIUM_BATCH_SIZE) {
          releasePdfium?.();
          releasePdfium = retainPdfium();
          extractedInBatch = 0;
        }
        if (pages.length === 0) throw new Error("the PDF had no pages");
        const source = {
          paperId: paper.id,
          title: paper.title,
          pages,
          extractedAt: new Date().toISOString(),
        };
        await savePdfTextDurably(projectId, source);
        // Into the live index too, as the reader does. Saving alone left the
        // text searchable only after the next full rebuild — "Indexed 15" and
        // none of the 15 findable until a restart.
        container.search.indexPdf(source);
        indexed += 1;
      } catch (error) {
        failed += 1;
        failures.push(paper.title);
        unreadIds.push(paper.id);
        reasons[paper.title] = readyCore().readFailureReason(errorMessage(error));
      } finally {
        // Object URLs from the ladder are per-document; leaking one per paper
        // across a whole library would hold every PDF in memory.
        if (revoke) URL.revokeObjectURL(revoke);
      }
      // After every item, including the last — the loop used to exit without a
      // final report whenever the last paper failed, so the panel was left showing
      // the counts from before it was tried: "Indexed 0, 18 could not be read" with
      // a total of 0.
      report(position + 1, paper.title);
    }
  } finally {
    releasePdfium?.();
  }

  // The corpus changed, so the cached index is stale by construction.
  container.search.invalidate();

  return { indexed, skipped, failed, failures, reasons, unreadIds };
}

// --- auto-index-library ---
/**
 * Keeping the library's PDFs indexed without being asked: once per session, after the index is
 * built, unindexed papers are fetched in the same polite sequential run as the button.
 * On by default on desktop, off on the web (visitor bandwidth). A failed paper is retried after a week.
 */

const AUTO_KEY = "thesis.search.pdf-auto";
const FAILED_KEY = "thesis.search.pdf-auto-failed";
/** Let the app settle before downloading anything. */
const START_DELAY_MS = 20_000;

export interface AutoIndexStatus {
  running: boolean;
  /** Who started the run going now: the background, or the Settings button. */
  source: "auto" | "button" | null;
  progress: LibraryIndexProgress | null;
  last: LibraryIndexResult | null;
  /** The last button run was cancelled, so `last` is partial. */
  stopped: boolean;
}

/** What a run reads and calls; tests pass their own. */
export interface AutoIndexDeps {
  projectId(): string | null;
  papersNeedingIndex: typeof papersNeedingIndex;
  indexLibraryPdfs: typeof indexLibraryPdfs;
}

const defaultDeps: AutoIndexDeps = {
  projectId: () => getContainer().projects.context.projectId,
  papersNeedingIndex,
  indexLibraryPdfs,
};
let currentDeps = defaultDeps;

/** Replace what a run reads; tests only. */
export function setAutoIndexDeps(next: AutoIndexDeps): void {
  currentDeps = next;
}

let status: AutoIndexStatus = { running: false, source: null, progress: null, last: null, stopped: false };
const listeners = new Set<() => void>();
let startedFor: string | null | undefined;
let controller: AbortController | null = null;

function set(next: Partial<AutoIndexStatus>): void {
  status = { ...status, ...next };
  for (const listener of listeners) listener();
}

export function autoIndexStatus(): AutoIndexStatus {
  return status;
}

export function subscribeAutoIndex(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function autoIndexEnabled(): boolean {
  const stored = readStored(AUTO_KEY);
  if (stored !== null) return stored === "1";
  const bridge = desktop();
  return bridge !== null && bridge.version !== "docs-demo";
}

export function setAutoIndexEnabled(on: boolean): void {
  // Not persisted when storage is blocked; this session still honours it.
  writeStored(AUTO_KEY, on ? "1" : "0");
  if (on) {
    void startAutoIndex(0);
    return;
  }
  controller?.abort();
  // Turned off, so the next "on" is a fresh start, not "already done" (27-09).
  startedFor = undefined;
}

function recentFailures(): Record<string, number> {
  const parsed = readStoredJson<unknown>(FAILED_KEY, {});
  if (!parsed || typeof parsed !== "object") return {};
  const failures = parsed as Record<string, number>;
  const inWindow = new Set(readyCore().recentFailureIds(failures, Date.now()));
  return Object.fromEntries(Object.entries(failures).filter(([id]) => inWindow.has(id)));
}

/** Forgetting means one extra retry, nothing worse. */
function rememberFailures(failures: Record<string, number>): void {
  writeStoredJson(FAILED_KEY, failures);
}

/**
 * Wait `ms`, or less if `signal` aborts first, so turning it off ends the run
 * at once (27-10). Exported for tests.
 */
export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    // A delay that runs out takes its listener off the run's long-lived signal (P2-257).
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Start the background run, once per project per session; a no-op when off, running, or done.
 */
export async function startAutoIndex(delayMs = START_DELAY_MS, deps: AutoIndexDeps = currentDeps): Promise<void> {
  if (!autoIndexEnabled() || status.running) return;
  const projectId = deps.projectId();
  if (startedFor === projectId) return;
  startedFor = projectId;

  const own = new AbortController();
  controller = own;
  const signal = own.signal;
  set({ running: true, source: "auto", progress: null });
  try {
    if (delayMs > 0) await abortableDelay(delayMs, signal);
    if (signal.aborted) return;

    const failures = recentFailures();
    const papers = (await deps.papersNeedingIndex()).filter((paper) => !(paper.id in failures));
    if (papers.length === 0) return;

    const result = await deps.indexLibraryPdfs(papers, {
      signal,
      onProgress: (progress) => set({ progress }),
    });
    // Stopped mid-run: the next user or project must not see this result.
    if (signal.aborted) return;

    const now = Date.now();
    // By id: two papers can share a title, and each failed on its own (27-11).
    for (const id of result.unreadIds) failures[id] = now;
    rememberFailures(failures);
    set({ last: result });
  } catch {
    // Background and best-effort: the button is still there, and says why.
  } finally {
    // A stopped run's cleanup must not end the run that replaced it.
    if (controller === own) {
      controller = null;
      set({ running: false, source: null, progress: null });
    }
  }
}

/**
 * The Settings button's run. Shares the status and the controller with the
 * background run, so it outlives the Settings screen, the nav chip shows it,
 * and either place can stop it. `null` when a run is already going.
 */
export async function runLibraryIndex(deps: AutoIndexDeps = currentDeps): Promise<LibraryIndexResult | null> {
  if (status.running) return null;
  const own = new AbortController();
  controller = own;
  set({ running: true, source: "button", progress: null, stopped: false });
  try {
    const papers = await deps.papersNeedingIndex();
    const result = await deps.indexLibraryPdfs(papers, {
      signal: own.signal,
      onProgress: (progress) => set({ progress }),
    });
    // A project switch replaced the controller: this result is the old project's.
    if (controller === own) set({ last: result, stopped: own.signal.aborted });
    return result;
  } finally {
    if (controller === own) {
      controller = null;
      set({ running: false, source: null, progress: null });
    }
  }
}

/**
 * Stop the run going now, keeping what it indexed. The background run is not
 * started again for this project this session: the reader asked it to stop.
 */
export function cancelLibraryIndex(): void {
  controller?.abort();
}

/**
 * Abort the run and forget it, on sign-out or a project switch: a run left
 * going reads the last project's papers into the next one's index.
 */
export function stopAutoIndex(): void {
  controller?.abort();
  controller = null;
  startedFor = undefined;
  set({ running: false, source: null, progress: null, last: null, stopped: false });
}

registerSessionReset(stopAutoIndex);
