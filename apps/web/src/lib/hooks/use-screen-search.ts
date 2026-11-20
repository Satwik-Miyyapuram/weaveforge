"use client";

import { useHybridSearchIndex, type WorkspaceSearchFn } from "@/lib/hooks/use-search-index";
import { readyCore } from "@/lib/rust-core";
import type { SearchKind } from "@weaveforge/core";
import { useCallback, useEffect, useMemo, useState } from "react";

// --- rank-filter ---
/**
 * Apply the ranked index to a screen's list while keeping entities the index
 * cannot see.
 *
 * The index is built from the workspace snapshot, which is the signed-in user's
 * own project. Screens also show items shared or pinned from other users; those
 * have no indexed document, so ranking alone would silently hide them. They
 * fall back to substring matching, which is what the whole screen used before.
 */
export interface RankFilterOptions<T> {
  items: readonly T[];
  query: string;
  kinds: readonly SearchKind[];
  /** Injected so this stays pure and testable — see `useSearchIndex`. */
  search: WorkspaceSearchFn;
  idOf(item: T): string;
  /** Text used for items absent from the index (shared/pinned). */
  fallbackText(item: T): string;
}

export function rankedFilter<T>({
  items,
  query,
  kinds,
  search,
  idOf,
  fallbackText,
}: RankFilterOptions<T>): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];

  const hits = search(trimmed, { kinds, limit: 500 });

  // Matching, ranking and the unindexed fallback live in Rust (`rank_filter`).
  // Ranked items first; unindexed matches keep their list order after them.
  const order = readyCore().rankFilterOrder(
    trimmed,
    hits.map((hit) => hit.entityId),
    items.map((item) => ({ id: idOf(item), fallbackText: fallbackText(item) })),
  );
  return order.map((index: number) => items[index] as T);
}

// --- use-screen-search ---


const NO_HITS: WorkspaceSearchFn = () => [];

/** Typing pause before the hybrid (encoder) search runs; keyword ranking does not wait. */
export const SCREEN_HYBRID_DEBOUNCE_MS = 250;

/**
 * A screen's search box, answered by the same index as the big search but only
 * for this screen's kinds. Without one (e.g. git commits) it matches text.
 * Returns a filter to run over the screen's items, ranked best first.
 */
export function useScreenSearch(query: string, ...kindList: SearchKind[]) {
  return useScreenSearchWith(query, kindList);
}

/** `useScreenSearch` with the container injectable, for tests. */
export function useScreenSearchWith(
  query: string,
  kindList: readonly SearchKind[],
  deps: Parameters<typeof useHybridSearchIndex>[1] = {},
) {
  const q = query.trim();
  const key = kindList.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content, not the fresh rest array
  const kinds = useMemo(() => kindList, [key]);
  const indexed = kinds.length > 0;
  // Only a typed query builds the index; an untouched list never reads the project.
  const { search: keywordSearch, searchHybrid, ready } = useHybridSearchIndex(indexed && q.length > 0, deps);
  // The hybrid answer replaces keyword ranking once it lands, tagged with its
  // query so a slow answer never overwrites a newer one. It waits for a pause in
  // typing: each ask is an encoder pass, and a stale one still costs the worker.
  const [hybrid, setHybrid] = useState<{ query: string; hits: ReturnType<WorkspaceSearchFn> } | null>(null);
  useEffect(() => {
    if (!indexed || !q || !ready) return;
    let live = true;
    const timer = setTimeout(() => {
      void searchHybrid(q, { kinds, limit: 500 }).then((hits) => {
        if (live) setHybrid({ query: q, hits });
      });
    }, SCREEN_HYBRID_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, indexed, kinds, ready, searchHybrid]);

  return useCallback(
    <T,>(items: readonly T[], idOf: (item: T) => string, text: (item: T) => string): T[] =>
      rankedFilter({
        items,
        query: q,
        kinds,
        search: indexed
          ? (s, options) => (hybrid && hybrid.query === s.trim() ? hybrid.hits : keywordSearch(s, options))
          : NO_HITS,
        idOf,
        fallbackText: text,
      }),
    [q, kinds, indexed, hybrid, keywordSearch],
  );
}
