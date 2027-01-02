import { getRealtimeClient } from "@/backend/providers/postgrest/parts-1";
import type { AppContainer } from "@/container/facades/index";
import { clearAllScreenCaches, clearScreenCachesForScreens } from "@/lib/cache/parts-2";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import type { ScreenId } from "@/lib/parts";
import { readyCore } from "@/lib/rust-core";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { ResourceType } from "@weaveforge/wasm";

// --- app-idb ---
/**
 * Shared IndexedDB handle for local caches. Screen cache and search index must open it at the same
 * version with every store in one upgrade handler, or the lower version fails with a VersionError.
 * One connection, opened on first use and kept.
 */
const APP_DB_NAME = "thesis-screen-cache";
export const SCREEN_STORE = "screens";
export const SEARCH_STORE = "search";
export const PDF_TEXT_STORE = "pdftext";
export const VECTOR_STORE = "vectors";
/** Reference-lookup results per document text fingerprint; see reference-lookup-cache.ts. */
export const REFERENCE_STORE = "references";
/** First-page previews of saved PDFs; see first-page-thumbs.ts. */
export const THUMB_STORE = "thumbs";

/** v1: screens. v2: search index. v3: PDF page text. v4: passage vectors. v5: references. v6: first-page previews. */
const APP_DB_VERSION = 6;

let opening: Promise<IDBDatabase> | null = null;

export function openAppDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  // The handlers below compare against this promise, not against the database:
  // the memo holds the *promise*, and a handler belonging to a previous
  // connection must not clear a newer one's.
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(APP_DB_NAME, APP_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Guarded per store: a fresh profile has neither, a v1 upgrade has screens.
      if (!db.objectStoreNames.contains(SCREEN_STORE)) db.createObjectStore(SCREEN_STORE);
      if (!db.objectStoreNames.contains(SEARCH_STORE)) db.createObjectStore(SEARCH_STORE);
      if (!db.objectStoreNames.contains(PDF_TEXT_STORE)) db.createObjectStore(PDF_TEXT_STORE);
      if (!db.objectStoreNames.contains(VECTOR_STORE)) db.createObjectStore(VECTOR_STORE);
      if (!db.objectStoreNames.contains(REFERENCE_STORE)) db.createObjectStore(REFERENCE_STORE);
      if (!db.objectStoreNames.contains(THUMB_STORE)) db.createObjectStore(THUMB_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      /**
       * Why a memoised handle is safe: another tab upgrading fires `versionchange` and this connection goes
       * dead; without these handlers every cache would fail silently.
       */
      db.onversionchange = () => {
        db.close();
        if (opening === pending) opening = null;
      };
      db.onclose = () => {
        if (opening === pending) opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  opening = pending;
  return pending;
}

/**
 * Drop the shared connection. Called at the end of a device wipe: the clears use this handle, so
 * closing first would just reopen it.
 */
export function closeAppDb(): void {
  const pending = opening;
  opening = null;
  if (!pending) return;
  void pending.then((db) => db.close()).catch(() => {
    /* the open failed; there is nothing to close */
  });
}

// --- blob-fetch-cache ---
/**
 * Cross-hook in-flight + settled cache for blob fetches. Settled blobs are bounded by bytes, LRU out
 * first (Map order is insertion order, so a read moves its entry to the end).
 */
export const BLOB_CACHE_BUDGET_BYTES = 12 * 1024 * 1024;
const settled = new Map<string, Blob>();
let settledBytes = 0;
const inflight = new Map<string, Promise<Blob | null>>();
let cacheGeneration = 0;

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (settled.size > 0) {
        settled.clear();
        settledBytes = 0;
      }
      for (const entry of allRepoCaches) {
        entry.settled.clear();
        settledTimes.get(entry.settled)?.clear();
      }
    }
  });
}

/** Forget every fetched blob; sign-out calls this so the next user refetches. */
export function clearBlobFetchCache(): void {
  cacheGeneration += 1;
  settled.clear();
  settledBytes = 0;
  inflight.clear();
}

function settledGet(key: string): Blob | undefined {
  const blob = settled.get(key);
  if (blob) {
    settled.delete(key);
    settled.set(key, blob);
  }
  return blob;
}

function settledSet(key: string, blob: Blob): void {
  const old = settled.get(key);
  if (old) {
    settled.delete(key);
    settledBytes -= old.size;
  }
  if (blob.size > BLOB_CACHE_BUDGET_BYTES) return;
  settled.set(key, blob);
  settledBytes += blob.size;
  for (const [oldest, evicted] of settled) {
    if (settledBytes <= BLOB_CACHE_BUDGET_BYTES) break;
    settled.delete(oldest);
    settledBytes -= evicted.size;
  }
}

function cacheKey(bucket: string, path: string): string {
  return `${bucket}\0${path}`;
}

function fetchBlobCached(
  bucket: string,
  path: string,
  fetcher: (path: string) => Promise<Blob>,
): Promise<Blob | null> {
  const key = cacheKey(bucket, path);
  const hit = settledGet(key);
  if (hit) return Promise.resolve(hit);

  const pending = inflight.get(key);
  if (pending) return pending;

  const gen = cacheGeneration;
  const promise = fetcher(path)
    .then((blob) => {
      if (gen === cacheGeneration) settledSet(key, blob);
      return blob;
    })
    .catch(() => null)
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

export async function fetchBlobsCached(
  bucket: string,
  paths: readonly string[],
  fetchOne: (path: string) => Promise<Blob>,
  fetchBatch?: (paths: string[]) => Promise<Map<string, Blob>>,
): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>();
  const missing: string[] = [];

  for (const path of paths) {
    const hit = settledGet(cacheKey(bucket, path));
    if (hit) out.set(path, hit);
    else missing.push(path);
  }

  if (missing.length === 0) return out;

  if (fetchBatch && missing.length > 1) {
    const alreadyInflight: Array<{ path: string; promise: Promise<Blob | null> }> = [];
    const toFetch: string[] = [];
    for (const path of missing) {
      const pending = inflight.get(cacheKey(bucket, path));
      if (pending) alreadyInflight.push({ path, promise: pending });
      else toFetch.push(path);
    }

    let batchPromise: Promise<void> = Promise.resolve();
    if (toFetch.length > 0) {
      const gen = cacheGeneration;
      const resolvers = new Map<string, (blob: Blob | null) => void>();
      const registered = new Map<string, Promise<Blob | null>>();
      for (const path of toFetch) {
        const key = cacheKey(bucket, path);
        let resolveOne!: (blob: Blob | null) => void;
        const p = new Promise<Blob | null>((resolve) => {
          resolveOne = resolve;
        });
        resolvers.set(path, resolveOne);
        registered.set(key, p);
        inflight.set(key, p);
      }
      batchPromise = fetchBatch(toFetch)
        .then((batch) => {
          for (const path of toFetch) {
            const blob = batch.get(path) ?? null;
            if (blob) {
              if (gen === cacheGeneration) settledSet(cacheKey(bucket, path), blob);
              out.set(path, blob);
            }
            resolvers.get(path)?.(blob);
          }
        })
        .catch(() => {
          for (const path of toFetch) resolvers.get(path)?.(null);
        })
        .finally(() => {
          for (const [key, p] of registered) {
            if (inflight.get(key) === p) inflight.delete(key);
          }
        });
    }

    await Promise.all([
      batchPromise,
      ...alreadyInflight.map(async ({ path, promise }) => {
        const blob = await promise;
        if (blob) out.set(path, blob);
      }),
    ]);
    return out;
  }

  await Promise.all(
    missing.map(async (path) => {
      const blob = await fetchBlobCached(bucket, path, fetchOne);
      if (blob) out.set(path, blob);
    }),
  );
  return out;
}

// --- project-lww-invalidator ---
/**
 * LWW cache invalidation over Realtime `proj:{projectId}` (plan §7.4).
 */
type RepoCache = Map<string, Promise<unknown>>;
type RepoSettled = Map<string, unknown>;

/** Releases one repository cache's registration. Idempotent: dispose and session reset may run in either order. */
export type RepoCacheDisposer = () => void;

type RepoCacheEntry = {
  resourceType?: ResourceType;
  cache: RepoCache;
  settled: RepoSettled;
};

/**
 * Every live repository cache. Entries must be unregistered on dispose, or every container rebuild leaks
 * two dozen more and every write walks them.
 */
const allRepoCaches: RepoCacheEntry[] = [];

let onWriteHook: ((resourceType?: ResourceType) => void) | undefined;
let registerHook: ((cache: RepoCache, dispose: RepoCacheDisposer) => void) | undefined;
let activeProjectId: () => string | null = () => null;

function logInvalidation(resourceType: string | undefined, repos: string[], screens: string[]): void {
  if (process.env.NODE_ENV === "production") return;
  console.debug(
    `[cache] invalidate write(${resourceType ?? "all"}) → repos[${repos.join(",")}] screens[${screens.join(",")}]`,
  );
}

/** `SCOPED_CACHE_INVALIDATION=0` turns scoped invalidation off, falling back to clearing everything. */
function isScopedCacheInvalidationEnabled(): boolean {
  return !(typeof process !== "undefined" && process.env.SCOPED_CACHE_INVALIDATION === "0");
}

export function setActiveProjectIdForCache(pid: () => string | null): void {
  activeProjectId = pid;
}

/** The project the caches are for: the open one. */
export function cacheProjectId(): string | null {
  return activeProjectId();
}

let repoCacheVisibilityBound = false;

function bindRepoCacheVisibilityEviction(): void {
  if (repoCacheVisibilityBound || typeof document === "undefined") return;
  repoCacheVisibilityBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    for (const { settled } of allRepoCaches) {
      settled.clear();
      settledTimes.get(settled)?.clear();
    }
  });
}

/**
 * Register a repository cache, and hand back the way to unregister it (via the register hook, already
 * invoked once per registration).
 */
export function registerRepoCacheEntry(entry: RepoCacheEntry): RepoCacheDisposer {
  bindRepoCacheVisibilityEviction();
  allRepoCaches.push(entry);
  const dispose: RepoCacheDisposer = () => {
    const index = allRepoCaches.indexOf(entry);
    if (index >= 0) allRepoCaches.splice(index, 1);
    entry.cache.clear();
    entry.settled.clear();
    settledTimes.get(entry.settled)?.clear();
  };
  registerHook?.(entry.cache, dispose);
  return dispose;
}

/** Forget every repository read memo, without touching the screen caches. */
export function clearRepoCaches(): void {
  for (const { cache, settled } of allRepoCaches) {
    cache.clear();
    settled.clear();
    settledTimes.get(settled)?.clear();
  }
}

export function invalidateAllRepoCaches(): void {
  clearRepoCaches();
  clearAllScreenCaches();
  logInvalidation(undefined, ["*"], ["*"]);
}

/**
 * Clear what a write of `resourceType` makes stale. Screens are cleared for
 * `projectId`, the project the write happened in; it defaults to the open one.
 */
export function invalidateForWrite(resourceType?: string, projectId: string | null = activeProjectId()): void {
  const scope =
    isScopedCacheInvalidationEnabled() && resourceType ? readyCore().writeScope(resourceType) : null;
  if (!resourceType || !scope) {
    invalidateAllRepoCaches();
    return;
  }

  const repoTypes = new Set<string>(scope.repoTypes);
  for (const entry of allRepoCaches) {
    if (!entry.resourceType || !repoTypes.has(entry.resourceType)) continue;
    entry.cache.clear();
    entry.settled.clear();
    settledTimes.get(entry.settled)?.clear();
  }

  clearScreenCachesForScreens(projectId, scope.screens);
  logInvalidation(resourceType, [...repoTypes], [...scope.screens]);
}

export function configureProjectCacheHooks(opts: {
  onWrite?: (resourceType?: ResourceType) => void;
  register?: (cache: RepoCache, dispose: RepoCacheDisposer) => void;
}): void {
  onWriteHook = opts.onWrite;
  registerHook = opts.register;
}

/**
 * Forget the hooks a container installed. Module-level slots, so a disposed container must take its
 * hooks with it or the next one's writes reach a dead invalidator.
 */
export function clearProjectCacheHooks(): void {
  onWriteHook = undefined;
  registerHook = undefined;
}

export function cacheWriteNotify(resourceType?: ResourceType): void {
  invalidateForWrite(resourceType);
  onWriteHook?.(resourceType);
}

export class ProjectLwwInvalidator {
  private channel: RealtimeChannel | null = null;

  clearLocal(resourceType?: ResourceType, projectId?: string | null) {
    invalidateForWrite(resourceType, projectId ?? undefined);
  }

  watch(db: SupabaseClient, projectId: string | null) {
    if (this.channel) void this.channel.unsubscribe();
    this.channel = null;
    if (!projectId) return;
    // Nobody else is looking at this project.
    // Same socket split as co-editing — see `getRealtimeClient`.
    const realtime = getRealtimeClient(db);
    this.channel = realtime.channel(`proj:${projectId}`, {
      config: { broadcast: { self: false }, private: true },
    });
    this.channel.on("broadcast", { event: "lww" }, ({ payload }) => {
      const resourceType =
        payload && typeof payload === "object" && "resourceType" in payload
          ? String((payload as { resourceType?: string }).resourceType)
          : undefined;
      const target = readyCore().lwwClearTarget(resourceType);
      if (target) {
        this.clearLocal(target as ResourceType, projectId);
      } else {
        invalidateAllRepoCaches();
      }
    });
    // Token first, then join: a private channel join without a token is anonymous and refused.
    // Nothing awaits the token, so a refusal is logged here; a replaced or disposed channel must not join.
    const channel = this.channel;
    void realtime.realtime
      .setAuth()
      .then(() => {
        if (this.channel === channel) channel.subscribe();
      })
      .catch((err: unknown) =>
        logToApp({ level: "warn", source: "realtime", message: "Realtime auth failed", detail: formatError(err) }),
      );
  }

  /**
   * Leave the project's channel. `watch(null)` does too, but session reset and container rebuilds never
   * call it, which held a private channel open per rebuild.
   */
  dispose(): void {
    if (this.channel) void this.channel.unsubscribe();
    this.channel = null;
  }

  notifyPeers(resourceType?: ResourceType) {
    if (!this.channel) return;
    const resource = readyCore().lwwNotifyResource(resourceType);
    // A broadcast that fails costs peers a fresh read later; log it, don't throw.
    void this.channel
      .send({ type: "broadcast", event: "lww", payload: resource ? { resourceType: resource } : {} })
      .catch((err: unknown) =>
        logToApp({ level: "warn", source: "realtime", message: "Realtime broadcast failed", detail: formatError(err) }),
      );
  }
}

// --- cache-repo ---
/**
 * In-memory caching decorator for repositories: reads memoized per (projectId, method, args), any write
 * clears the cache. Concurrent identical reads share one promise. Settled reads are trusted for the
 * core's `revalidateAfterMs`, then refetched (an offline failure serves the older answer). Failed reads,
 * and reads in flight when the cache is cleared, are not cached.
 */
export type CacheRepoOpts = {
  resourceType?: ResourceType;
  sharedCache?: Map<string, Promise<unknown>>;
  sharedSettled?: Map<string, unknown>;
};

function normalizeOpts(
  opts?: CacheRepoOpts | Map<string, Promise<unknown>>,
  legacySettled?: Map<string, unknown>,
): CacheRepoOpts {
  if (opts instanceof Map) {
    return { sharedCache: opts, sharedSettled: legacySettled };
  }
  return opts ?? {};
}

/** Cap settled entries per repository cache so per-item reads cannot grow unbounded. */
const MAX_SETTLED = 64;

/** When each settled key was stored, per settled map (shared maps share it). */
const settledTimes = new WeakMap<Map<string, unknown>, Map<string, number>>();

function timesFor(settled: Map<string, unknown>): Map<string, number> {
  let times = settledTimes.get(settled);
  if (!times) {
    times = new Map();
    settledTimes.set(settled, times);
  }
  return times;
}

export function cacheRepo<R extends object>(
  inner: R,
  reads: readonly string[],
  writes: readonly string[],
  pid: () => string | null,
  opts?: CacheRepoOpts | Map<string, Promise<unknown>>,
  legacySettled?: Map<string, unknown>,
): R {
  const { resourceType, sharedCache, sharedSettled } = normalizeOpts(opts, legacySettled);
  const cache = sharedCache ?? new Map<string, Promise<unknown>>();
  const settled = sharedSettled ?? new Map<string, unknown>();
  const settledAt = timesFor(settled);
  registerRepoCacheEntry({ resourceType, cache, settled });
  let lastPid: string | null | undefined;
  return new Proxy(inner, {
    get(target, prop) {
      const value = (target as Record<string | symbol, unknown>)[prop];
      if (typeof value !== "function") return value;
      const fn = value as (...a: unknown[]) => unknown;
      const name = String(prop);

      if (reads.includes(name)) {
        return (...args: unknown[]) => {
          const cur = pid();
          if (cur !== lastPid) {
            cache.clear();
            settled.clear();
            settledAt.clear();
            lastPid = cur;
          }
          const key = `${cur ?? "-"}|${name}|${JSON.stringify(args)}`;
          if (settled.has(key) && Date.now() - (settledAt.get(key) ?? 0) < readyCore().screenCachePolicy().revalidateAfterMs) {
            const hitValue = settled.get(key);
            settled.delete(key);
            settled.set(key, hitValue);
            return Promise.resolve(hitValue);
          }
          // `cache` holds reads in flight only. A clear removes `p`, and a read
          // that finds itself gone was overtaken by a write: answer, don't keep.
          const hit = cache.get(key);
          if (hit) return hit;
          const p: Promise<unknown> = Promise.resolve(fn.apply(target, args)).then(
            (v) => {
              if (cache.get(key) === p) {
                cache.delete(key);
                settled.delete(key);
                settled.set(key, v);
                settledAt.set(key, Date.now());
                while (settled.size > MAX_SETTLED) {
                  const oldest = settled.keys().next().value;
                  if (oldest === undefined) break;
                  settled.delete(oldest);
                  settledAt.delete(oldest);
                }
              }
              return v;
            },
            (err) => {
              if (cache.get(key) !== p) throw err;
              cache.delete(key);
              if (settled.has(key)) return settled.get(key);
              throw err;
            },
          );
          cache.set(key, p);
          return p;
        };
      }

      if (writes.includes(name)) {
        return async (...args: unknown[]) => {
          const result = await fn.apply(target, args);
          cache.clear();
          settled.clear();
          settledAt.clear();
          cacheWriteNotify(resourceType);
          return result;
        };
      }

      return fn.bind(target);
    },
  }) as R;
}

// --- prefetch-screen ---
/** Warm screen data on tab hover. Best-effort: a failed warm-up stays silent. */
export function prefetchScreenForPath(pathname: string): void {
  const screen = readyCore().screenForPath(pathname) as ScreenId | null;
  if (!screen) return;

  void import("@/bootstrap")
    .then(({ ensureContainer }) => ensureContainer())
    .then((c) => warmScreen(c, screen))
    .catch(() => {});
}

/**
 * Start the loads a screen renders from and return them, so the caller owns any failure. The switch is
 * exhaustive over {@link ScreenId}: a new screen without a case stops compiling.
 */
export function warmScreen(c: AppContainer, screen: ScreenId): Promise<unknown> {
  switch (screen) {
    case "papers":
      return c.papers.loadScreenData();
    case "vault":
      return c.vault.loadScreenData();
    case "graph":
      return c.graph.loadScreenData();
    case "lists":
      return c.readingLists.loadScreenData();
    case "experiments":
      return c.experiments.loadScreenData();
    case "plan":
      return c.plan.loadScreenData();
    case "logbook":
      return c.logbook.loadEntries();
    case "report":
      return c.report.loadScreenData();
    case "report-overleaf":
      // The Overleaf tab renders the report screen's data under its own cache
      // key, plus the full paper rows its export needs. Warming one key does
      // not warm the other, so both loads are started.
      return Promise.all([c.report.loadScreenData(), c.papers.listPapers()]);
    case "shared-with-me":
      return c.sharing.loadSharedWithMeScreen();
    default:
      // Every ScreenId is handled above; this only type-checks while that
      // stays true.
      screen satisfies never;
      return Promise.resolve();
  }
}
