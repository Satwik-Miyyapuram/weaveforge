/**
 * The pages the find ticks need: each page that holds a match, once, with its
 * text runs and height. Pages without a match never move a tick, so they are
 * not copied into the core.
 */
export function findMarkPages<T, M extends { pageIndex: number }>(
  matches: readonly M[],
  pageItems: ReadonlyMap<number, T>,
  heightOf: (page: number) => number,
): { pageIndex: number; items: T | undefined; height: number }[] {
  const seen = new Set<number>();
  const pages: { pageIndex: number; items: T | undefined; height: number }[] = [];
  for (const { pageIndex } of matches) {
    if (seen.has(pageIndex)) continue;
    seen.add(pageIndex);
    pages.push({ pageIndex, items: pageItems.get(pageIndex + 1), height: heightOf(pageIndex + 1) });
  }
  return pages;
}
