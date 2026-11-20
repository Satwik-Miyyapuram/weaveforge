/**
 * Scrollbar ticks for find matches when the reader keeps text items only for
 * the pages near the view (P3). Each page with a match is read once for the
 * call, its tick placed, and its items let go with the call.
 */
import type { PageTextItem } from "@weaveforge/wasm";
import { readyCore, type RustCore } from "@/lib/rust-core";

type FindMarks = RustCore["findMarks"];
type FindMarkMatch = Parameters<FindMarks>[0][number];
type FindMarkPage = Parameters<FindMarks>[2][number];
export type FindMark = ReturnType<FindMarks>[number];

export interface FindMarksSource {
  /** Page height (0-based index), in the same units the ticks are laid out in. */
  height: (pageIndex: number) => number;
  /** A page's text items (1-based page number). */
  read: (pageNumber: number) => Promise<readonly PageTextItem[]>;
  /** True once a newer search replaced this one. */
  isCancelled: () => boolean;
}

/** The ticks, or null when the search was replaced while pages loaded. */
export async function findMarksOnDemand(
  matches: readonly FindMarkMatch[],
  numPages: number,
  source: FindMarksSource,
): Promise<FindMark[] | null> {
  if (matches.length === 0) return [];
  const items = new Map<number, FindMarkPage["items"]>();
  for (const { pageIndex } of matches) {
    if (items.has(pageIndex)) continue;
    let pageItems: FindMarkPage["items"];
    try {
      pageItems = (await source.read(pageIndex + 1)) as FindMarkPage["items"];
    } catch {
      // Unreadable page: its ticks sit at the page top.
      pageItems = undefined;
    }
    if (source.isCancelled()) return null;
    items.set(pageIndex, pageItems);
  }
  return readyCore().findMarks(
    matches,
    numPages,
    Array.from({ length: numPages }, (_, i) => ({
      pageIndex: i,
      items: items.get(i),
      height: source.height(i),
    })),
  );
}
