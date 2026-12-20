"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { DocumentMetrics } from "./document-host";

/**
 * External store for per-tab live editor metrics (`text`, `cursor`).
 *
 * Keeping metrics out of `WorkspaceScreen` React state prevents every keystroke
 * from re-rendering the Explorer, PaneView, and unrelated open tabs. Only the
 * status bar, outline section, and active preview tab subscribe.
 */
export interface WorkspaceMetricsStore {
  get(key: string): DocumentMetrics | undefined;
  set(key: string, next: DocumentMetrics): void;
  keepOpen(open: ReadonlySet<string>): void;
  subscribe(key: string, listener: () => void): () => void;
}

export function createMetricsStore(): WorkspaceMetricsStore {
  const values = new Map<string, DocumentMetrics>();
  const listeners = new Map<string, Set<() => void>>();

  const notify = (key: string) => {
    const subs = listeners.get(key);
    if (!subs) return;
    for (const listener of subs) listener();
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
    },
    keepOpen(open) {
      for (const key of values.keys()) {
        if (!open.has(key)) {
          values.delete(key);
          notify(key);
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
        if (set!.size === 0) listeners.delete(key);
      };
    },
  };
}

/** Subscribe to live metrics for a single open document key. */
export function useDocumentMetrics(
  store: WorkspaceMetricsStore,
  key: string | undefined,
): DocumentMetrics | undefined {
  return useSyncExternalStore(
    (listener) => (key ? store.subscribe(key, listener) : () => {}),
    () => (key ? store.get(key) : undefined),
    () => undefined,
  );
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
