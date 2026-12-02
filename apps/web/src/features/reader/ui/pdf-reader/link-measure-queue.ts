/**
 * The idle drain that measures each page's links against its text layer.
 *
 * An entry carries only the page number, its text items and the links found;
 * the page's text content (fonts, styles, every glyph run) is fetched again
 * when its turn comes and dropped after. Holding it for every linked page
 * until the drain finished pinned tens of MB on a 300-page paper.
 */
import type { PdfLink } from "@weaveforge/core";

export interface QueuedLinks<Item = unknown> {
  pageNumber: number;
  items: Item[];
  found: PdfLink[];
}

export interface LinkMeasureSteps<Content, Viewport, Item> {
  /** Yields to the browser between pages. */
  pause: () => Promise<void>;
  /** The page's text content and unscaled viewport, fetched afresh. */
  load: (pageNumber: number) => Promise<{ content: Content; viewport: Viewport }>;
  measure: (content: Content, viewport: Viewport, items: Item[], found: PdfLink[]) => Promise<PdfLink[]>;
  isCancelled: () => boolean;
}

/**
 * Measures each queued page in turn. A page that fails keeps its estimate (it
 * is left out of the result). Null when cancelled. Always empties the queue.
 */
export async function measureQueuedLinks<Content, Viewport, Item>(
  queue: QueuedLinks<Item>[],
  steps: LinkMeasureSteps<Content, Viewport, Item>,
): Promise<Map<number, PdfLink[]> | null> {
  const measured = new Map<number, PdfLink[]>();
  try {
    while (queue.length > 0) {
      if (steps.isCancelled()) return null;
      await steps.pause();
      if (steps.isCancelled()) return null;
      const entry = queue.shift()!;
      try {
        const { content, viewport } = await steps.load(entry.pageNumber);
        if (steps.isCancelled()) return null;
        measured.set(entry.pageNumber, await steps.measure(content, viewport, entry.items, entry.found));
      } catch {
        /* estimate instead */
      }
    }
    return steps.isCancelled() ? null : measured;
  } finally {
    queue.length = 0;
  }
}
