/**
 * The page's text layer: one invisible span per word PDFium reads, laid over
 * the glyphs so selection, find and citation marks follow the words.
 *
 * Each span is placed at its word's box and stretched with scaleX to the
 * width PDFium measured for the glyphs, so the span ends where the drawn word
 * ends whatever font the browser picks — the same fit pdf.js's `TextLayer`
 * made against its own text, without loading pdf.js.
 *
 * Link boxes are measured against that same layout: the characters under a
 * `/Link` are found with DOM `Range` rectangles, never by dividing a run's
 * width by its character count.
 */
import type { PageViewport } from "@/lib/pdf-viewport";
import type { PdfLink } from "@weaveforge/core";
import type { PageTextItem } from "@weaveforge/wasm";
import { glyphsInBox } from "./glyph-search";

const FONT_FAMILY = "sans-serif";

/** `m · n` for PDF affine matrices `[a, b, c, d, e, f]`: `n` applies first, then `m`. */
export function multiplyTransform(m: readonly number[], n: readonly number[]): number[] {
  const [a1 = 1, b1 = 0, c1 = 0, d1 = 1, e1 = 0, f1 = 0] = m;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = n;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/**
 * Where a word's span goes on a page whose unrotated box is `viewBox`
 * (`[x0, y0, x1, y1]`, PDF user space): its top-left corner as a percentage of
 * the page, its font height and its angle (radians, clockwise on screen), all
 * at scale 1.
 */
export function textRunPlacement(
  item: Pick<PageTextItem, "transform">,
  viewBox: readonly number[],
): { left: number; top: number; fontHeight: number; angle: number } {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = viewBox;
  // The word's box with y pointing down from the page's top-left corner.
  const tx = [a, -b, c, -d, e - x0, y1 - f];
  const width = x1 - x0 || 1;
  const height = y1 - y0 || 1;
  return {
    // (x, y) is the box's lower start corner; its top-left is one height up.
    left: ((tx[4]! + tx[2]!) / width) * 100,
    top: ((tx[5]! + tx[3]!) / height) * 100,
    fontHeight: Math.hypot(tx[2]!, tx[3]!),
    angle: Math.atan2(tx[1]!, tx[0]!),
  };
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/** The width `str` takes at `fontHeight` px in the layer's font; 0 when it cannot be measured. */
function measuredWidth(str: string, fontHeight: number): number {
  // A canvas never added to the page: it measures text and holds no bitmap.
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (!measureContext) return 0;
  measureContext.font = `${fontHeight}px ${FONT_FAMILY}`;
  return measureContext.measureText(str).width;
}

/**
 * Lays `items` out in `container` for `viewport` and returns one span per
 * item, in order. The container follows `--scale-factor`, so a zoom only
 * resets that (`rescaleTextLayer`).
 */
export function createPdfTextLayer(
  container: HTMLElement,
  items: readonly PageTextItem[],
  viewport: PageViewport,
): HTMLElement[] {
  container.classList.add("pdf-text-content");
  container.style.setProperty("--scale-factor", String(viewport.scale));
  const viewBox = viewport.viewBox as number[];
  const pageWidth = viewBox[2]! - viewBox[0]!;
  const pageHeight = viewBox[3]! - viewBox[1]!;
  container.style.width = `calc(var(--scale-factor) * ${pageWidth}px)`;
  container.style.height = `calc(var(--scale-factor) * ${pageHeight}px)`;
  // The stylesheet turns the unrotated layout with the page.
  container.dataset.mainRotation = String(viewport.rotation);
  const fragment = document.createDocumentFragment();
  const spans = items.map((item) => {
    const span = document.createElement("span");
    span.textContent = item.str;
    const { left, top, fontHeight, angle } = textRunPlacement(item, viewBox);
    span.style.left = `${left}%`;
    span.style.top = `${top}%`;
    span.style.fontSize = `calc(var(--scale-factor) * ${fontHeight}px)`;
    span.style.fontFamily = FONT_FAMILY;
    const natural = item.str ? measuredWidth(item.str, fontHeight) : 0;
    const transforms = [angle ? `rotate(${angle}rad)` : "", natural > 0 ? `scaleX(${item.width / natural})` : ""];
    const transform = transforms.filter(Boolean).join(" ");
    if (transform) span.style.transform = transform;
    fragment.append(span);
    if (item.hasEOL) {
      const br = document.createElement("br");
      br.setAttribute("role", "presentation");
      fragment.append(br);
    }
    return span;
  });
  container.append(fragment);
  return spans;
}

/** Marks `container` as holding a finished layer laid out for `rotation`. */
export function markTextLayerBuilt(container: HTMLElement, rotation: number): void {
  container.dataset.builtRotation = String(rotation);
}

/** Forgets the mark, before a rebuild or an evict empties the layer. */
export function clearTextLayerBuilt(container: HTMLElement): void {
  delete container.dataset.builtRotation;
}

/**
 * Rescales a finished layer to `scale` when only the zoom changed; false when
 * it must be rebuilt. Every word is placed and sized by `--scale-factor`, so
 * the layer follows the new value. A rebuild measures every word again, which
 * is what made a pane resize lag with several readers open.
 */
export function rescaleTextLayer(container: HTMLElement, rotation: number, scale: number): boolean {
  if (container.dataset.builtRotation !== String(rotation)) return false;
  container.style.setProperty("--scale-factor", String(scale));
  return true;
}

interface Box { left: number; top: number; right: number; bottom: number }

function intersects(a: Box, b: Box): boolean {
  return Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
}

// Measure character boundaries in the layer's actual DOM layout. Never infer an
// individual character's width by dividing the total run width by its length.
export function measureLinkTextRanges(
  shell: HTMLElement,
  textDivs: readonly (HTMLElement | undefined)[],
  items: readonly PageTextItem[],
  links: readonly PdfLink[],
  viewport: PageViewport,
): PdfLink[] {
  const origin = shell.getBoundingClientRect();
  let cursor = 0;
  const runs = items.map((item, index) => {
    const start = cursor;
    cursor += item.str.length + (item.hasEOL ? 1 : 0);
    const node = textDivs[index]?.firstChild;
    return { item, start, node, box: textDivs[index]?.getBoundingClientRect() };
  });
  // Each glyph's rect is read only when a search needs it: a link usually
  // touches a few glyphs of a long run.
  const glyphCache = new Map<number, { offsets: number[]; boxes: (DOMRect | undefined)[] }>();
  const range = document.createRange();
  return links.map((link) => {
    if (!link.url && !link.dest && !link.destName) return link;
    const projected = viewport.convertToViewportRectangle(link.rect);
    const box = {
      left: origin.left + Math.min(projected[0]!, projected[2]!),
      right: origin.left + Math.max(projected[0]!, projected[2]!),
      top: origin.top + Math.min(projected[1]!, projected[3]!),
      bottom: origin.top + Math.max(projected[1]!, projected[3]!),
    };
    const ranges: { start: number; end: number }[] = [];
    runs.forEach((run, index) => {
      const node = run.node;
      if (!node || node.nodeType !== Node.TEXT_NODE || !run.item.str.trim() || !run.box || !intersects(box, run.box)) return;
      let glyphs = glyphCache.get(index);
      if (!glyphs) {
        const offsets = [0];
        for (const character of run.item.str) offsets.push(offsets[offsets.length - 1]! + character.length);
        glyphs = { offsets, boxes: [] };
        glyphCache.set(index, glyphs);
      }
      const { offsets, boxes } = glyphs;
      const measure = (i: number) => {
        let glyph = boxes[i];
        if (!glyph) {
          range.setStart(node, offsets[i]!);
          range.setEnd(node, offsets[i + 1]!);
          glyph = range.getBoundingClientRect();
          boxes[i] = glyph;
        }
        return glyph;
      };
      let active: { start: number; end: number } | null = null;
      for (const i of glyphsInBox(offsets.length - 1, measure, box)) {
        const start = run.start + offsets[i]!;
        const end = run.start + offsets[i + 1]!;
        if (active && active.end === start) active.end = end;
        else {
          active = { start, end };
          ranges.push(active);
        }
      }
    });
    return { ...link, textRanges: ranges };
  });
}

/**
 * Indexes of the page's text runs that can reach a link box.
 * A run's box is drawn generously around its origin (its width plus two font
 * heights each way), so a rotated or skewed run is never wrongly dropped; it
 * only saves laying out the page's other runs.
 */
export function linkCandidateItems(
  items: readonly Pick<PageTextItem, "str" | "transform" | "width">[],
  viewport: Pick<PageViewport, "transform" | "convertToViewportRectangle">,
  links: readonly PdfLink[],
): number[] {
  const boxes = links
    .filter((link) => link.url || link.dest || link.destName)
    .map((link) => {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(link.rect);
      return { left: Math.min(x1!, x2!), right: Math.max(x1!, x2!), top: Math.min(y1!, y2!), bottom: Math.max(y1!, y2!) };
    });
  const [a, b, c, d, e, f] = viewport.transform as number[];
  const scale = Math.hypot(a!, b!);
  const picked: number[] = [];
  items.forEach((run, index) => {
    if (!run.str.trim()) return;
    const [, , rc, rd, re, rf] = run.transform;
    const fontHeight = Math.hypot(a! * rc! + c! * rd!, b! * rc! + d! * rd!);
    const x = a! * re! + c! * rf! + e!;
    const y = b! * re! + d! * rf! + f!;
    const reach = (run.width ?? 0) * scale + 2 * fontHeight;
    const near = { left: x - reach, right: x + reach, top: y - reach, bottom: y + reach };
    if (boxes.some((box) => intersects(box, near))) picked.push(index);
  });
  return picked;
}

/**
 * Measure a page's internal links against a throwaway text layer, off screen.
 * Links are read before any page is drawn, so the layout is built for the
 * measurement and discarded. Only the runs near a link are laid out: a whole
 * page's spans and rectangle reads were garbage the renderer's heap kept.
 */
export function measurePdfLinks(
  items: readonly PageTextItem[],
  viewport: PageViewport,
  links: readonly PdfLink[],
): PdfLink[] {
  if (!links.length) return [...links];
  const picked = linkCandidateItems(items, viewport, links);
  const shell = document.createElement("div");
  shell.className = "pdf-measure-shell";
  shell.setAttribute("aria-hidden", "true");
  shell.style.width = `${viewport.width}px`;
  shell.style.height = `${viewport.height}px`;
  const host = document.createElement("div");
  shell.append(host);
  document.body.append(shell);
  try {
    const spans = createPdfTextLayer(host, picked.map((index) => items[index]!), viewport);
    const divs: (HTMLElement | undefined)[] = new Array(items.length);
    picked.forEach((index, k) => { divs[index] = spans[k]; });
    return measureLinkTextRanges(shell, divs, items, links, viewport);
  } finally {
    shell.remove();
  }
}
