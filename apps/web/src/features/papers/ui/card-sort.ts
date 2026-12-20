/** The papers cards' Sort select. Stored as one value per workspace; never trusted as-is. */
import type { PaperSummary } from "@weaveforge/core";

export type PaperSortKey = "added" | "edited" | "title" | "year";

export const PAPER_SORTS: readonly { value: PaperSortKey; label: string }[] = [
  { value: "added", label: "Sort: Added" },
  { value: "edited", label: "Sort: Edited" },
  { value: "title", label: "Sort: Title" },
  { value: "year", label: "Sort: Year" },
];

/** Keeps a stored sort only when it is known; anything else is Added. */
export function sanitizePaperSort(raw: unknown): PaperSortKey {
  return PAPER_SORTS.some((s) => s.value === raw) ? (raw as PaperSortKey) : "added";
}

// A paper file may lack its stamps (read as missing, not ""), so a missing one is oldest.
const stamp = (value: string | undefined) => value ?? "";

const byKey: Record<PaperSortKey, (a: PaperSummary, b: PaperSummary) => number> = {
  added: (a, b) => stamp(b.createdAt).localeCompare(stamp(a.createdAt)),
  edited: (a, b) => stamp(b.updatedAt).localeCompare(stamp(a.updatedAt)),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
  // Newest year first; papers without a year go last.
  year: (a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || 0,
};

/** A sorted copy; the input keeps its order. */
export function sortPapers<T extends PaperSummary>(papers: readonly T[], key: PaperSortKey): T[] {
  return [...papers].sort(byKey[key]);
}
