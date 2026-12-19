/** The page the reader last scrolled to, in the document it was in. */
export type PageScrolled = { doc: unknown; page: number };

/**
 * What the page effect does now. Only a new page or a new document moves the
 * view: a re-render alone must not, or it stops a smooth jump at whichever page
 * is passing by. A page the tracker followed the scroll to does not move it
 * either. The tracker can step twice before one render (10 -> 9, then 10 -> 8),
 * so `tracked` lists its steps in order; a render of one of them uses up that
 * step and the ones before it. `held` is the zoom's hold on the view: the next
 * page change that is not a tracker step does not scroll, and releases it.
 */
export function pageScrollStep(
  last: PageScrolled | null,
  doc: unknown,
  page: number,
  tracked: readonly number[],
  held: boolean,
): { scrollTo: number | null; tracked: number[]; clearHeld: boolean } {
  if (!last || last.doc !== doc) return { scrollTo: page, tracked: [], clearHeld: false };
  if (last.page === page) return { scrollTo: null, tracked: [...tracked], clearHeld: false };
  const at = tracked.indexOf(page);
  if (at >= 0) return { scrollTo: null, tracked: tracked.slice(at + 1), clearHeld: false };
  return held ? { scrollTo: null, tracked: [...tracked], clearHeld: true } : { scrollTo: page, tracked: [], clearHeld: false };
}

/**
 * Whether the page tracker may follow the scroll to `best`. While the
 * reader's own jump to `jumping` is in flight, the pages it passes are not the
 * page: the counter and Previous/Next stay on the target (typing 13 then
 * Previous went to page 3, the page passing by, less one). The jump ends when
 * its page is the one in view, or when the scroll stops.
 */
export function trackerFollows(jumping: number | null, best: number): boolean {
  return jumping === null || jumping === best;
}

type Box = { top: number; height: number };

/**
 * The scroller's scrollTop that shows `host` at the `block` spot, from their
 * screen boxes. Only the reader's scroller moves: scrollIntoView also scrolled
 * the window, which on a phone hid the project bar and the reader head.
 */
export function scrollTopFor(container: Box, scrollTop: number, host: Box, block: "start" | "center"): number {
  const y = scrollTop + host.top - container.top;
  return Math.max(0, block === "start" ? y : y - (container.height - host.height) / 2);
}
