import { readBackendConfig } from "@/backend/parts";
import { isLocalMode } from "@/backend/providers/files/no-account-mode";
import { createDataClient } from "@/backend/providers/postgrest/parts-1";
import type { CitationFormat } from "@/features/overleaf/application/parts";
import { hasScreenCacheData, screenCacheKey } from "@/lib/cache/parts-2";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { type AppLogInput, logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { readyCore } from "@/lib/rust-core";
import { readStored, writeStored } from "@/lib/safe-storage";
import type {
  Clock,
  IdGenerator,
  QuotationType,
  VaultPage,
  VaultPageSummary,
} from "@weaveforge/core";

// --- ai-proposals-changed ---
/** Fired after anything changes the AI review queue. */
export const AI_PROPOSALS_CHANGED_EVENT = "ai-proposals-changed";

/**
 * Say the review queue changed. The pending memo goes first, so whichever
 * listener reads next gets the new queue, not the cached one.
 */
export function announceAiProposalsChanged(proposals: { forgetPending(): void }): void {
  proposals.forgetPending();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AI_PROPOSALS_CHANGED_EVENT));
}

// --- best-effort ---
/**
 * Run a service-worker side task whose failure must not affect startup, and
 * log the failure so it is not silent.
 */
export async function bestEffort(
  message: string,
  task: () => Promise<unknown> | unknown,
  log: (input: AppLogInput) => void = logToApp,
): Promise<void> {
  try {
    await task();
  } catch (err) {
    log({
      level: "warn",
      source: "service-worker",
      message,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

// --- blob-output ---
/** Triggers a browser download of a blob under the given filename. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Zip bytes as an `application/zip` Blob; copied into a fresh buffer so a view onto a
 * larger or shared buffer carries only itself.
 */
export function zipToBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: "application/zip" });
}

/** A blob as a `data:` URL; a `blob:` URL dies with its page, so exports embed this instead. */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("The file could not be read."));
    reader.readAsDataURL(blob);
  });
}

// --- breakpoints ---
/**
 * App-wide mobile ↔ desktop layout breakpoint.
 * Keep in sync with `@media (min-width: 900px)` in styles/nav.css (nav sidebar, shell).
 */
export const DESKTOP_BREAKPOINT_PX = 900;

/**
 * Below this width the desktop sidebar starts collapsed, as the icon rail (tablet-sized windows).
 * Keep in sync with the media query in `hooks/use-layout-breakpoint.ts`.
 */
export const RAIL_COLLAPSE_BELOW_PX = 1100;

// --- cache-storage ---
/**
 * Drops every Cache Storage entry for this origin; best-effort. A leaf on purpose: the
 * crash-recovery path imports it and must not pull in feature modules.
 */
export async function clearCacheStorage(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  } catch {
    /* best-effort */
  }
}

// --- citation-format-preference ---
/** Editor cite insert modes — `wikilink` is the historical default. */
export type EditorCitationFormat = CitationFormat | "wikilink";

export const EDITOR_CITATION_FORMATS: readonly EditorCitationFormat[] = [
  "wikilink",
  "latex",
  "pandoc",
  "footnote",
  "raw",
] as const;

export const EDITOR_CITATION_FORMAT_LABELS: Record<EditorCitationFormat, string> = {
  wikilink: "[[Title]]",
  latex: "LaTeX \\cite{}",
  pandoc: "Pandoc [@key]",
  footnote: "Footnote [^key]",
  raw: "Raw cite key",
};

export function citationFormatStorageKey(projectId: string | null | undefined): string {
  return readyCore().citationFormatStorageKey(projectId ?? undefined);
}

export function parseEditorCitationFormat(raw: unknown): EditorCitationFormat {
  return readyCore().parseEditorCitationFormat(typeof raw === "string" ? raw : undefined) as EditorCitationFormat;
}

// --- clipboard ---
/** Copy text to the clipboard and answer whether it got there; callers show "Copied" only on true. */
export async function copyText(text: string): Promise<boolean> {
  try {
    const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (!clip?.writeText) return false;
    await clip.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// --- commit-enter ---
/**
 * An Enter that commits a field, not one confirming an IME composition (`isComposing`, or
 * keyCode 229 on older engines).
 */
export function isCommitEnter(event: {
  key: string;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}): boolean {
  return readyCore().isCommitEnter(event.key, event.keyCode, !!event.nativeEvent?.isComposing);
}

// --- create-note-from-query ---
export type CreateNoteResult<P> = { ok: true; page: P } | { ok: false; error: string };

/**
 * Create a note titled by a search query. A failure comes back as a message to
 * show, and is logged; it never rejects, since the palette calls it unawaited.
 * Returns null for a blank query.
 */
export async function createNoteFromQuery<P>(
  query: string,
  add: (input: { title: string }) => Promise<P>,
): Promise<CreateNoteResult<P> | null> {
  const title = query.trim();
  if (!title) return null;
  try {
    return { ok: true, page: await add({ title }) };
  } catch (err) {
    const detail = formatError(err);
    logToApp({ level: "warn", source: "jump-to", message: "Creating a note from search failed.", detail });
    return { ok: false, error: `Could not create the note: ${detail}` };
  }
}

// --- data-client ---
/**
 * @deprecated Prefer wireBackend() from @/backend/wire-backend.
 * Browser data client singleton for legacy call sites.
 */
export function getDataClient() {
  // The legacy call sites reach for the client directly rather than through
  // the container, so this is where a copy working on this computer has to be
  // answered too — otherwise those few screens alone would go to the network.
  if (isLocalMode()) throw new Error("This is not available in files mode: the no-account copy has no database.");

  const config = readBackendConfig();
  const url = config.supabaseUrl;
  const key = config.supabaseAnonKey;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY. " +
        "Copy apps/web/.env.local.example to .env.local and fill it in.",
    );
  }
  return createDataClient(url, key, config.dataUrl);
}

// --- empty ---
/** Stable empty collections for hook dependency arrays (react-hooks-cleanup-plan Class A). */
const EMPTY_ARR: readonly never[] = [];
const EMPTY_MAP = new Map() as unknown as ReadonlyMap<string, never>;
const EMPTY_SET = new Set() as unknown as ReadonlySet<never>;

export function emptyArray<T>(): T[] {
  return EMPTY_ARR as unknown as T[];
}

export function emptyMap<K, V>(): Map<K, V> {
  return EMPTY_MAP as unknown as Map<K, V>;
}

export function emptySet<T>(): Set<T> {
  return EMPTY_SET as unknown as Set<T>;
}

// --- go-to-route ---
/**
 * Go to an app route. A route with a `#hash` on the page already open only
 * changes the hash, since a router push there fires no `hashchange` and the
 * page (Settings picks its tab by hash) would not notice.
 */
export function goToRoute(
  route: string,
  push: (route: string) => void,
  location: Pick<Location, "pathname" | "hash"> = window.location,
): void {
  const at = route.indexOf("#");
  const path = at < 0 ? route : route.slice(0, at);
  if (at >= 0 && location.pathname.replace(/\/$/, "") === path) {
    location.hash = route.slice(at + 1);
    return;
  }
  push(route);
}

// --- ink-haptics-preference ---
/** Whether pen haptics play while drawing. On by default; a per-device preference. */
const STORAGE_KEY = "thesis.inkHaptics";

export function parseInkHapticsOn(raw: unknown): boolean {
  return readyCore().inkHapticsOn(typeof raw === "string" ? raw : undefined);
}

export function readInkHapticsOn(): boolean {
  return parseInkHapticsOn(readStored(STORAGE_KEY));
}

export function writeInkHapticsOn(on: boolean): void {
  writeStored(STORAGE_KEY, on ? "on" : "off");
}

// --- latest-gate ---
/**
 * Drops answers from requests a newer one has replaced. Call the gate when a
 * request starts; the check it returns is true only while no later request
 * has started, so a slow, older answer cannot overwrite a newer one.
 */
export function latestGate(): () => () => boolean {
  let seq = 0;
  return () => {
    const mine = ++seq;
    return () => mine === seq;
  };
}

// --- notify-each ---
/**
 * Tell every listener, in order; one that throws is logged under `area` and skipped.
 * Listeners are copied first, so (un)subscribing mid-notify affects the next call only.
 */
export function notifyEach<A extends unknown[]>(
  listeners: Iterable<(...args: A) => void>,
  area: string,
  ...args: A
): void {
  for (const listener of [...listeners]) {
    try {
      listener(...args);
    } catch (error) {
      console.warn(`[${area}] a listener failed:`, error);
    }
  }
}

// --- page-text ---
/**
 * The body text a card, backlink or hashtag scan can see: the full body once hydrated,
 * else the summary's `bodyPreview`. Uses `in`, not `body || bodyPreview`, so a summary is never
 * mistaken for an empty body (that once persisted an empty body over a real note).
 */
export function noteBodyText(page: VaultPageSummary | VaultPage): string {
  const full = "body" in page && typeof page.body === "string" ? page.body : undefined;
  const preview = "bodyPreview" in page && typeof page.bodyPreview === "string" ? page.bodyPreview : undefined;
  if (fitsIndexCap(full) && fitsIndexCap(preview)) {
    return readyCore().noteBodyText(full, preview);
  }
  // Above the 16Mi UTF-16 cap the Rust rule is not used: keep the original TS rule.
  return full || preview || "";
}

/**
 * Whether a body or preview is within the index cap, the limit the wasm rules enforce. A text
 * above it keeps the original TS rule rather than failing the call.
 */
function fitsIndexCap(text: string | undefined): boolean {
  return text === undefined || readyCore().textWithinCap(text);
}

/**
 * Whether a list entry carries its full body yet. An editor seeded from a summary would save
 * `undefined` back over the note.
 */
export function isHydratedPage(page: VaultPageSummary | VaultPage): page is VaultPage {
  // Summary rows carry `body: ""` beside `bodyPreview`, so `"body" in page` alone is not enough:
  // a preview marks a summary (a full `VaultPage` keeps it empty).
  if (!("body" in page) || typeof page.body !== "string") return false;
  const rawPreview: unknown = "bodyPreview" in page ? page.bodyPreview : undefined;
  // A truthy preview that is not a string is not a usable stand-in: the page is a summary (TS rule).
  if (rawPreview && typeof rawPreview !== "string") return false;
  const body = page.body;
  const preview = typeof rawPreview === "string" ? rawPreview : undefined;
  if (!fitsIndexCap(body) || !fitsIndexCap(preview)) {
    // Above the cap the Rust rule is not used: keep the original TS rule.
    return !preview;
  }
  return readyCore().isHydratedPage(body, preview);
}

// --- pdf-lib ---
/**
 * Loading pdf.js, shared by the reader and the ink editor's PDF backgrounds. The loader is shared
 * state on purpose: the bundle is a megabyte, and whichever feature asks first pays for it.
 */
export type PdfLib = typeof import("pdfjs-dist");

/** The pdf.js bundle is a megabyte; it is fetched once, on the first open. */
let pdfLibPromise: Promise<PdfLib> | null = null;

export async function loadPdfLib(
  importPdfJs: () => Promise<PdfLib> = () => import("pdfjs-dist"),
): Promise<PdfLib> {
  if (!pdfLibPromise) {
    pdfLibPromise = importPdfJs().then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return lib;
    });
    // A failed load is retried on the next open, not kept until a reload.
    pdfLibPromise.catch(() => {
      pdfLibPromise = null;
    });
  }
  return pdfLibPromise;
}

// --- perf ---
/**
 * Dev-only timings for responsive UI work; values hold no user content, IDs or URLs.
 * Common keys: screen.{id}.memory_cache_hit, screen.{id}.idb_ms, screen.{id}.fetch_ms,
 * nav.overlay_skipped, nav.cache_hit, nav.route_ms
 */
type PerfTimings = Record<string, number>;

declare global {
  interface Window {
    __thesisPerf?: PerfTimings;
  }
}

function enabled(): boolean {
  return process.env.NODE_ENV !== "production" && typeof window !== "undefined";
}

export function recordPerf(name: string, valueMs: number): void {
  if (!enabled()) return;
  const store = (window.__thesisPerf ??= {});
  store[name] = Math.round(valueMs * 10) / 10;
}

export function perfNow(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

export function recordPerfSince(name: string, startedAt: number): void {
  recordPerf(name, perfNow() - startedAt);
}

// --- quotation-types ---
/** Quotation types in the order the pickers list them. */
export const QUOTATION_TYPES: readonly QuotationType[] = ["direct", "paraphrase", "summary"];

/** Display label for each quotation type, shared by the paper and reader annotation lists. */
export const QUOTATION_TYPE_LABELS: Record<QuotationType, string> = {
  direct: "Direct",
  paraphrase: "Paraphrase",
  summary: "Summary",
};

// --- relay-url ---
/**
 * Where the hosted page reaches a relay route (`/api/arxiv`, …): the axum relay when
 * `NEXT_PUBLIC_RELAY_URL` is set, else the own origin. Shells keep their in-process relay.
 */
export function relayUrl(path: string): string {
  return readyCore().relayUrl(relayBase(), path);
}

/** The relay route path inside `url`, so same-origin checks also accept a relay URL. */
export function relayPath(url: string): string {
  return readyCore().relayPath(relayBase(), url);
}

function relayBase(): string | null {
  // Spelled out in full so Next inlines it into the client bundle.
  const base = process.env.NEXT_PUBLIC_RELAY_URL?.trim().replace(/\/+$/, "");
  return base && desktop() === null ? base : null;
}

/**
 * The relay that holds shared documents, or null when the build has none. Unlike `relayBase`,
 * the desktop uses it too: its in-process relay has no shared documents.
 */
export function collabRelayOrigin(): string | null {
  return process.env.NEXT_PUBLIC_RELAY_URL?.trim().replace(/\/+$/, "") || null;
}

// --- run-reported ---
/**
 * Run a screen action and show its failure instead of leaving it unhandled:
 * an error goes to `onError` as a message. `settle` runs either way, e.g. to
 * clear a busy flag or reload. Resolves whether the action succeeded.
 */
export async function runReported(
  action: () => Promise<unknown>,
  onError: (message: string) => void,
  settle?: () => void,
): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (err) {
    onError(formatError(err));
    return false;
  } finally {
    settle?.();
  }
}

// --- screens ---
/**
 * Every screen that keeps a `useScreenData` cache, named once, so the route table, the
 * invalidation map and the prefetch switch cannot drift. Seeded from the `useScreenData` call sites.
 */
export const SCREEN_IDS = [
  "papers",
  "vault",
  "graph",
  "lists",
  "experiments",
  "plan",
  "logbook",
  "report",
  "report-overleaf",
  "shared-with-me",
] as const;

export type ScreenId = (typeof SCREEN_IDS)[number];

// --- screen-for-path ---
/** Skip nav overlay when cached data exists (show stale content while revalidating). */
export function hasScreenCacheForPath(pathname: string, projectId: string | null): boolean {
  const screen = (readyCore().screenForPath(pathname) ?? null) as ScreenId | null;
  if (!screen) return false;
  return hasScreenCacheData(screenCacheKey(projectId, screen));
}

// --- session-lost ---
/**
 * Whether this window's account sign-in was lost while the app stayed open (desktop), so server
 * refusals are shown as a lost sign-in. Module state because `formatError` runs outside React.
 */
let lost = false;

export function setSessionLost(value: boolean): void {
  lost = value;
}

export function isSessionLost(): boolean {
  return lost;
}

export const SESSION_LOST_MESSAGE = "You're signed out. Sign in to load this.";

/** A server refusal that, with no sign-in, means "sign in" rather than "not allowed". */
export function isSignedOutRefusal(message: string, code: string | null): boolean {
  // formatError calls this too, and it can run before the wasm core loads (or
  // in a test with no preload). When the core is not ready, report no refusal
  // rather than throw back into the formatter.
  try {
    return readyCore().isSignedOutRefusal(message, code);
  } catch {
    return false;
  }
}

// --- shortcut-label ---
/** Whether this is a Mac. Without a navigator (prerender) it is not. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

// --- system ---
/** The clock, the id generator and random bytes: the non-deterministic edges tests replace. */

/** Concrete system Clock — injected so domain/use-cases stay pure & testable. */
export const systemClock: Clock = {
  nowIso: () => new Date().toISOString(),
};

/** UUID generator backed by the platform crypto. */
export const uuidIds: IdGenerator = {
  newId: () => crypto.randomUUID(),
};

/** `n` cryptographically random bytes; async to match the port (`CreateShareLinkUseCase`). */
export const randomBytes: (n: number) => Promise<Uint8Array> = async (n) => {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
};

// --- workspace-changes ---
/**
 * One place that says the workspace changed; carries only a table name, since listeners re-read.
 * Module-level, not in the container: the container is rebuilt on project change.
 */
export type WorkspaceChangeListener = (table: string) => void;

const listeners = new Set<WorkspaceChangeListener>();

/** Listen. Returns the unsubscribe, which callers should actually call. */
export function onWorkspaceChange(listener: WorkspaceChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Announce a change. A throwing listener is logged and does not stop the others or the write. */
export function notifyWorkspaceChange(table: string): void {
  notifyEach(listeners, "workspace-changes", table);
}

/** Drop every listener. For tests, which should not leak into each other. */
export function resetWorkspaceChangeListeners(): void {
  listeners.clear();
}
