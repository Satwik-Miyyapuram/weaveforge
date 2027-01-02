export type ReadingPriority = "high" | "normal" | "low";

const PRIORITY_KEY = "wf.paper.priority.v1";

let priorityCache: Record<string, ReadingPriority> | null = null;
const lastPageCache = new Map<string, number | null>();
let storageListenerAttached = false;

function ensureStorageListener(): void {
  if (storageListenerAttached || typeof window === "undefined") return;
  storageListenerAttached = true;
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key === PRIORITY_KEY) {
      priorityCache = null;
    }
    if (!e.key || e.key.includes("reader.place")) {
      lastPageCache.clear();
    }
  });
}

/** Clears in-memory caches (for unit tests). */
export function resetReadingPriorityCacheForTest(): void {
  priorityCache = null;
  lastPageCache.clear();
}

function readPriorityMap(): Record<string, ReadingPriority> {
  if (typeof localStorage === "undefined") return {};
  ensureStorageListener();
  if (priorityCache) return priorityCache;
  try {
    const raw = localStorage.getItem(PRIORITY_KEY);
    if (!raw) {
      priorityCache = {};
      return priorityCache;
    }
    const parsed = JSON.parse(raw) as unknown;
    priorityCache =
      parsed && typeof parsed === "object" ? { ...(parsed as Record<string, ReadingPriority>) } : {};
    return priorityCache;
  } catch {
    priorityCache = {};
    return priorityCache;
  }
}

export function getPaperPriority(paperId: string): ReadingPriority {
  return readPriorityMap()[paperId] ?? "normal";
}

export function setPaperPriority(paperId: string, priority: ReadingPriority): void {
  if (typeof localStorage === "undefined") return;
  try {
    const map = { ...readPriorityMap() };
    if (priority === "normal") delete map[paperId];
    else map[paperId] = priority;
    priorityCache = map;
    localStorage.setItem(PRIORITY_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage failures
  }
}

/**
 * Reads the reader's saved last-read 1-based page for a paper from localStorage
 * (written by `use-reading-place.ts`), returning null if unread.
 */
export function readPaperLastPage(paperId: string): number | null {
  if (typeof localStorage === "undefined") return null;
  ensureStorageListener();
  if (lastPageCache.has(paperId)) return lastPageCache.get(paperId) ?? null;
  const keys = [
    `wf.reader.place:${paperId}`,
    `thesis.reader.place:${paperId}`,
    `reader.place.${paperId}`,
  ];
  for (const k of keys) {
    try {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { page?: number; pageNumber?: number };
      const p = parsed?.page ?? parsed?.pageNumber;
      if (typeof p === "number" && Number.isInteger(p) && p >= 1) {
        lastPageCache.set(paperId, p);
        return p;
      }
    } catch {
      // Ignore malformed entry
    }
  }
  lastPageCache.set(paperId, null);
  return null;
}
