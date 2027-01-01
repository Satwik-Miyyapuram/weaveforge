export type ReadingPriority = "high" | "normal" | "low";

const PRIORITY_KEY = "wf.paper.priority.v1";

function readPriorityMap(): Record<string, ReadingPriority> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(PRIORITY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, ReadingPriority>) : {};
  } catch {
    return {};
  }
}

export function getPaperPriority(paperId: string): ReadingPriority {
  return readPriorityMap()[paperId] ?? "normal";
}

export function setPaperPriority(paperId: string, priority: ReadingPriority): void {
  if (typeof localStorage === "undefined") return;
  try {
    const map = readPriorityMap();
    if (priority === "normal") delete map[paperId];
    else map[paperId] = priority;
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
      if (typeof p === "number" && Number.isInteger(p) && p >= 1) return p;
    } catch {
      // Ignore malformed entry
    }
  }
  return null;
}
