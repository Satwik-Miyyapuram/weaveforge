/**
 * Extracts exact client rects for a DOM selection within a single PDF page's
 * `.pdf-reader-textlayer`.
 *
 * Calling `domRange.getClientRects()` directly on a cross-page selection walks
 * intermediate block containers (the page sheet, page divider, and writing
 * margin wrapper), producing giant bounding boxes that flood the entire next
 * page and margin. Walking only `Text` nodes inside each page's text layer and
 * measuring per-text-node sub-ranges guarantees only real glyph line boxes are
 * highlighted, clamped to the page bounds.
 */

export interface ClientBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface TextRectRangeLike {
  readonly startContainer: Node;
  readonly startOffset: number;
  readonly endContainer: Node;
  readonly endOffset: number;
  intersectsNode(node: Node): boolean;
}

export function clampRectToPage(
  cr: { left: number; top: number; width: number; height: number },
  pageBox: { left: number; top: number; right: number; bottom: number },
): ClientBox | null {
  if (cr.width < 1 || cr.height < 1) return null;
  const left = Math.max(cr.left, pageBox.left);
  const top = Math.max(cr.top, pageBox.top);
  const right = Math.min(cr.left + cr.width, pageBox.right);
  const bottom = Math.min(cr.top + cr.height, pageBox.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  return { left, top, right, bottom, width, height };
}

/**
 * Collects glyph-level client rects from `textLayer` that intersect `domRange`,
 * clamped to `pageBox`. Never includes wrapper containers or the writing margin.
 */
export function collectPageSelectionRects(
  domRange: TextRectRangeLike,
  textLayer: Element,
  pageBox: { left: number; top: number; right: number; bottom: number },
): ClientBox[] {
  const doc = textLayer.ownerDocument;
  if (!doc) return [];

  const walker = doc.createTreeWalker(textLayer, 4 /* NodeFilter.SHOW_TEXT */);
  const sub = doc.createRange();
  const rects: ClientBox[] = [];

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (!domRange.intersectsNode(textNode)) continue;

    const start = textNode === domRange.startContainer ? domRange.startOffset : 0;
    const end = textNode === domRange.endContainer ? domRange.endOffset : textNode.length;
    if (end <= start) continue;
    if (textNode.data.slice(start, end).trim().length === 0) continue;

    sub.setStart(textNode, start);
    sub.setEnd(textNode, end);
    const list = sub.getClientRects();
    for (let i = 0; i < list.length; i++) {
      const clamped = clampRectToPage(list[i]!, pageBox);
      if (clamped) rects.push(clamped);
    }
  }

  return rects;
}
