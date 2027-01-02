"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { DocumentMetrics } from "./document-host";

/**
 * External store for per-tab live editor metrics (`text`, `cursor`).
 *
 * Keeping metrics out of `WorkspaceScreen` React state prevents every keystroke
 * from re-rendering the Explorer, PaneView, and unrelated open tabs. Only the
 * status bar, outline section, and active preview tab subscribe — so once a
 * tab has no active subscribers, its `text` string is dropped (retaining only
 * the tiny `cursor` position) rather than pinning multi-MB strings for every
 * previously visited tab.
 */
export interface WorkspaceMetricsStore {
  get(key: string): DocumentMetrics | undefined;
  set(key: string, next: DocumentMetrics): void;
  keepOpen(open: ReadonlySet<string>): void;
  /** Drop retained `text` bodies for every key outside `keepKeys`, preserving cursor positions. */
  prune(keepKeys: ReadonlySet<string>): void;
  subscribe(key: string, listener: () => void): () => void;
}

export function createMetricsStore(): WorkspaceMetricsStore {
  const values = new Map<string, DocumentMetrics>();
  const listeners = new Map<string, Set<() => void>>();
  const pendingDrop = new Set<string>();

  const notify = (key: string) => {
    const subs = listeners.get(key);
    if (!subs) return;
    for (const listener of subs) listener();
  };

  const stripText = (key: string, notifySubs: boolean) => {
    const current = values.get(key);
    if (!current || current.text === undefined) return;
    if (current.cursor) {
      values.set(key, { cursor: current.cursor });
    } else {
      values.delete(key);
    }
    if (notifySubs) notify(key);
  };

  // Defer text eviction to a microtask so synchronous unsubscribe+resubscribe
  // pairs (StrictMode, component remounts, or commit-order `set` before
  // `subscribe`) preserve `text`, while truly inactive tabs release it right away.
  const scheduleDrop = (key: string) => {
    if (pendingDrop.has(key)) return;
    pendingDrop.add(key);
    queueMicrotask(() => {
      pendingDrop.delete(key);
      if (!listeners.has(key)) stripText(key, false);
    });
  };

  return {
    get(key) {
      return values.get(key);
    },
    set(key, next) {
      const prev = values.get(key);
      if (
        prev &&
        prev.text === next.text &&
        prev.cursor?.line === next.cursor?.line &&
        prev.cursor?.col === next.cursor?.col
      ) {
        return;
      }
      values.set(key, next);
      notify(key);
      if (!listeners.has(key) && next.text !== undefined) {
        scheduleDrop(key);
      }
    },
    keepOpen(open) {
      for (const key of values.keys()) {
        if (!open.has(key)) {
          values.delete(key);
          notify(key);
        }
      }
    },
    prune(keepKeys) {
      for (const key of [...values.keys()]) {
        if (!keepKeys.has(key)) {
          stripText(key, true);
        }
      }
    },
    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set!.delete(listener);
        if (set!.size === 0) {
          listeners.delete(key);
          scheduleDrop(key);
        }
      };
    },
  };
}

const getServerSnapshot = (): DocumentMetrics | undefined => undefined;

/** Subscribe to live metrics for a single open document key. */
export function useDocumentMetrics(
  store: WorkspaceMetricsStore,
  key: string | undefined,
): DocumentMetrics | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (key ? store.subscribe(key, listener) : () => {}),
    [store, key],
  );
  const getSnapshot = useCallback(
    () => (key ? store.get(key) : undefined),
    [store, key],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** Debounce rapidly changing text (e.g. WASM outline/word-count scans) while keeping initial render immediate. */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
