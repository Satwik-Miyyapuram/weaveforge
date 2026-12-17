/**
 * A page's text items, shared by everything that reads them: the extraction
 * pass, the link measure, the text layer and the locus match. PDFium does not
 * keep them, so each ask walks the page's characters again and makes a fresh
 * copy of every word. Only a few recent pages stay, and the cache goes with
 * its document.
 */
export const TEXT_CONTENT_PAGES = 8;

interface TextItemsDoc<Item> {
  /** 0-based. */
  pageTextItems(pageIndex: number): Item[];
}

const byDoc = new WeakMap<object, Map<number, unknown[]>>();

/** `pageNumber` is 1-based. A read that throws is not kept. */
export function pageTextItems<Item>(doc: TextItemsDoc<Item>, pageNumber: number): Item[] {
  let pages = byDoc.get(doc);
  if (!pages) {
    pages = new Map();
    byDoc.set(doc, pages);
  }
  const kept = pages.get(pageNumber) as Item[] | undefined;
  if (kept) {
    // Most recent last, so the first key is the one to drop.
    pages.delete(pageNumber);
    pages.set(pageNumber, kept);
    return kept;
  }
  const items = doc.pageTextItems(pageNumber - 1);
  pages.set(pageNumber, items);
  if (pages.size > TEXT_CONTENT_PAGES) pages.delete(pages.keys().next().value!);
  return items;
}
