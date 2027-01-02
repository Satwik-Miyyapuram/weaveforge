/** The page straddling the scroll host's top edge, and how far into it we are. */
export function topPageAnchor(host: HTMLElement): { page: number; offset: number } | null {
  const pages = host.querySelectorAll<HTMLElement>("[data-page]");
  if (pages.length === 0) return null;
  const top = host.getBoundingClientRect().top;
  let lo = 0;
  let hi = pages.length - 1;
  let matchIdx = -1;
  let matchRel = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];
    if (!page) break;
    const rel = page.getBoundingClientRect().top - top;
    if (rel <= 0) {
      matchIdx = mid;
      matchRel = rel;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const matched = matchIdx >= 0 ? pages[matchIdx] : undefined;
  if (!matched) return null;
  return { page: Number(matched.dataset.page), offset: matchRel === 0 ? 0 : -matchRel };
}

/**
 * How far to move the scroll host so the anchor page sits `offset` px above
 * the top edge again. `pageRel` is the page's top relative to the host's top.
 */
export function scrollDeltaForAnchor(pageRel: number, offset: number): number {
  return pageRel + offset;
}
