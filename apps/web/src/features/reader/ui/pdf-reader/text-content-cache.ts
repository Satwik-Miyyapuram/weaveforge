/**
 * A page's text content, shared by everything that reads it: the extraction
 * pass, the link measure, the text layer and the locus match. pdf.js does not
 * keep it, so each ask is a worker round trip and a fresh copy of every item.
 * Only a few recent pages stay, and the cache goes with its document.
 */
export const TEXT_CONTENT_PAGES = 8;

interface TextContentDoc<Content> {
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<Content> }>;
}

const byDoc = new WeakMap<object, Map<number, Promise<unknown>>>();

export function pageTextContent<Content>(doc: TextContentDoc<Content>, pageNumber: number): Promise<Content> {
  let pages = byDoc.get(doc);
  if (!pages) {
    pages = new Map();
    byDoc.set(doc, pages);
  }
  const kept = pages.get(pageNumber) as Promise<Content> | undefined;
  if (kept) {
    // Most recent last, so the first key is the one to drop.
    pages.delete(pageNumber);
    pages.set(pageNumber, kept);
    return kept;
  }
  const pending = doc.getPage(pageNumber).then((page) => page.getTextContent());
  pages.set(pageNumber, pending);
  pending.catch(() => {
    if (pages.get(pageNumber) === pending) pages.delete(pageNumber);
  });
  if (pages.size > TEXT_CONTENT_PAGES) pages.delete(pages.keys().next().value!);
  return pending;
}
