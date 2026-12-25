"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useProject } from "@/features/projects";
import {
  clearScreenCachesForScreens,
  getScreenCache,
  idbSetScreenCache,
  isScreenCacheFresh,
  readPersistedScreen,
  screenCacheKey,
  setScreenCache,
} from "@/lib/cache/parts-2";
import { clearRepoCaches } from "@/lib/cache/parts-1";
import { perfNow, recordPerf, recordPerfSince } from "@/lib/parts";
import { formatError, isNetworkFailure } from "@/lib/format-error";
import { logToApp } from "@/lib/error-report/app-log";
import type { ScreenId } from "@/lib/parts";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useScreenShown } from "@/lib/screen-shown";

/** A PostgREST error body: the request log has it already. */
function isPostgrestError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && "details" in err && "hint" in err;
}

/**
 * Load screen data with stale-while-revalidate: show cached payload instantly on
 * remount, refresh in the background.
 *
 * Three things write to this state — a memory-cache hit, an IndexedDB restore
 * and the network — and only the network is allowed the last word. Ordering is
 * enforced with two counters rather than one, because the two rules are not the
 * same rule:
 *
 *   * `requestSeq` (bumped when a request *starts*) decides which network answer
 *     is the newest. Without it, a project switch could paint the previous
 *     project's screen when the older request happened to answer last.
 *   * `completedLoads` (bumped when a request *finishes*) decides whether a
 *     restored payload is still worth showing. A single shared counter cannot
 *     answer both: the reload effect runs after the restore effect, so the
 *     restore would always observe a newer counter and drop every payload it
 *     read — silently disabling the offline restore this hook exists for.
 *
 * `screen` is a {@link ScreenId} rather than a string because it *is* a cache
 * key: a misspelt one is not an error anywhere, it is a screen whose data is
 * never cleared on a write and never warmed on a hover.
 *
 * The IndexedDB restore is best-effort and the network write to it is observed
 * rather than fired and forgotten: a cache that stops working without saying so
 * is the failure this hook exists to prevent, and the write is the only place
 * that failure would be visible. (It cannot reject today — `idbSetScreenCache`
 * swallows its own errors — which is the other half of why the ceiling on it
 * needs to be measurable.)
 */
export function useScreenData<T>(screen: ScreenId, load: () => Promise<T>) {
  const { current, loading: projectsLoading } = useProject();
  const projectId = current?.id ?? null;
  const cacheKey = screenCacheKey(projectId, screen);
  // Before the first project list lands the key is the no-project one; a load
  // now would be thrown away (and fetched again) when the project arrives.
  const waiting = projectsLoading && current == null;

  const [data, setData] = useState<T | null>(() => getScreenCache<T>(cacheKey) ?? null);
  const [loading, setLoading] = useState(() => getScreenCache<T>(cacheKey) == null);
  const [error, setError] = useState<string | null>(null);

  /** Identifies the newest request. Only its answer may be written. */
  const requestSeq = useRef(0);
  /** How many network loads have landed; a restore that predates one is stale. */
  const completedLoads = useRef(0);
  /**
   * The loader is a caller-supplied closure, so it is deliberately not a
   * dependency: a screen that passes an inline lambda would otherwise re-issue
   * its whole load on every render. Holding the latest closure in a ref makes
   * that explicit instead of accidental.
   */
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (waiting || getScreenCache<T>(cacheKey) != null) return;
    let active = true;
    const startedAt = perfNow();
    const loadsAtStart = completedLoads.current;
    void readPersistedScreen<T>(cacheKey).then((cached) => {
      recordPerfSince(`screen.${screen}.idb_ms`, startedAt);
      if (!active || cached == null) return;
      // A payload from a previous session is worth showing only while nothing
      // fresher has arrived. If a load has already landed, this one loses.
      if (completedLoads.current !== loadsAtStart) return;
      if (getScreenCache<T>(cacheKey) != null) return;
      // Stamped with when it was fetched, not now: a payload restored after a
      // reload must not count as fresh, or the revalidation below is skipped.
      setScreenCache(cacheKey, cached.value, cached.fetchedAt);
      setData(cached.value);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [cacheKey, screen, waiting]);

  const reload = useCallback(async () => {
    if (waiting) return;
    const startedAt = perfNow();
    const seq = (requestSeq.current += 1);
    const cached = getScreenCache<T>(cacheKey);
    if (cached !== undefined) {
      setData(cached);
      setLoading(false);
      recordPerf(`screen.${screen}.memory_cache_hit`, 1);
      if (isScreenCacheFresh(cacheKey)) return;
    } else {
      recordPerf(`screen.${screen}.memory_cache_hit`, 0);
      setLoading(true);
    }
    setError(null);
    try {
      const fresh = await loadRef.current();
      // Superseded while in flight — a manual refresh, or a project switch.
      if (seq !== requestSeq.current) return;
      // `Date.now()` because this payload *was* fetched now; the restore path
      // above passes the time the server answered, which is a different moment.
      setScreenCache(cacheKey, fresh, Date.now());
      // Observed, not discarded. This promise cannot reject today —
      // `idbSetScreenCache` catches everything internally so a quota error never
      // reaches a caller — but a write nobody can observe is a write nobody can
      // measure, and the offline restore is the feature whose quiet failure is
      // invisible until the network is gone. Recording the failure here is what
      // would make a regression in the cache show up as a number rather than as
      // "the app is offline and the cache is empty and nothing said why".
      void idbSetScreenCache(cacheKey, fresh).catch(() => {
        recordPerf(`screen.${screen}.idb_write_failed`, 1);
      });
      setData(fresh);
      completedLoads.current += 1;
      recordPerfSince(`screen.${screen}.fetch_ms`, startedAt);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      const message = formatError(err);
      // State alone is gone with the window; the log is what a report can read.
      // Offline and PostgREST errors are logged by the request layer already.
      if (!isNetworkFailure(err) && !isPostgrestError(err)) {
        logToApp({
          level: "error",
          source: "screen",
          message: `${screen} failed to load: ${message}`,
          detail: err instanceof Error ? err.stack : undefined,
        });
      }
      setError(message);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [cacheKey, screen, waiting]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // A screen kept mounted behind another (`keep-alive.tsx`) revalidates when
  // it comes back: an app write while it was hidden cleared its cache, and
  // `reload` returns at once when the payload is still fresh.
  const active = useScreenActive();
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void reload();
    wasActive.current = active;
  }, [active, reload]);

  useScreenShown(screen, data != null);

  /**
   * Reload past the freshness window. `reload` trusts a cache younger than
   * the core's `revalidateAfterMs`, which is right for a tab switch and
   * wrong straight after this screen changed something itself: a write that
   * reaches the store by a path the write-watch does not see left the old
   * payload "fresh", and the screen showed what had just been undone. The
   * repository memo behind the loader is cleared too, or the reload would be
   * answered from it.
   */
  const refresh = useCallback(async () => {
    clearRepoCaches();
    clearScreenCachesForScreens(projectId, [screen]);
    await reload();
  }, [projectId, screen, reload]);

  return { data, loading: loading && data == null, error, reload, refresh, setData };
}
