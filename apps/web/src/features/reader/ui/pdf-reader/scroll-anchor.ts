/** The page straddling the scroll host's top edge, and how far into it we are. */
export function topPageAnchor(host: HTMLElement): { page: number; offset: number } | null {
  const top = host.getBoundingClientRect().top;
  let anchor: { page: number; offset: number } | null = null;
  for (const page of host.querySelectorAll<HTMLElement>("[data-page]")) {
    const rel = page.getBoundingClientRect().top - top;
    if (rel > 0) break;
    anchor = { page: Number(page.dataset.page), offset: -rel };
  }
  return anchor;
}

/**
 * How far to move the scroll host so the anchor page sits `offset` px above
 * the top edge again. `pageRel` is the page's top relative to the host's top.
 */
export function scrollDeltaForAnchor(pageRel: number, offset: number): number {
  return pageRel + offset;
}
