/**
 * The page's text layer: one invisible span per text run PDFium reads, laid
 * over the glyphs so selection, find and citation marks follow the text.
 *
 * Runs and spans follow pdf.js 4.10 (`getTextContent` in `buildTextItems`,
 * `TextLayer` here): a span sits at its run's baseline less the font's ascent,
 * in the run's generic family, and is stretched with scaleX to the width the
 * PDF gives, so highlights drawn from span rectangles keep the shape they had
 * when pdf.js built the layer.
 *
 * Link boxes are measured against that same layout: the characters under a
 * `/Link` are found with DOM `Range` rectangles, never by dividing a run's
 * width by its character count.
 */
import type { PageViewport } from "@/lib/pdf-viewport";
import type { PdfLink } from "@weaveforge/core";
import type { PageTextItem } from "@weaveforge/wasm";
import { glyphsInBox } from "./glyph-search";

const DEFAULT_FONT_FAMILY = "sans-serif";
/** pdf.js's ascent when the browser gives no font metrics. */
const DEFAULT_FONT_ASCENT = 0.8;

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
 * Where a run's span goes on a page whose unrotated box is `viewBox`
 * (`[x0, y0, x1, y1]`, PDF user space): its top-left corner in page units, its
 * font height and its angle (radians, clockwise on screen), all at scale 1.
 * `ascent` is the share of the font's height above the baseline.
 */
export function textRunPlacement(
  item: Pick<PageTextItem, "transform">,
  viewBox: readonly number[],
  ascent: number,
): { left: number; top: number; fontHeight: number; angle: number } {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  const [x0 = 0, , , y1 = 0] = viewBox;
  // The run's font matrix with y pointing down from the page's top-left corner.
  const tx = [a, -b, c, -d, e - x0, y1 - f];
  const angle = Math.atan2(tx[1]!, tx[0]!);
  const fontHeight = Math.hypot(tx[2]!, tx[3]!);
  const fontAscent = fontHeight * ascent;
  // (e, f) is on the baseline; the span's top is one ascent above it.
  return angle === 0
    ? { left: tx[4]!, top: tx[5]! - fontAscent, fontHeight, angle }
    : { left: tx[4]! + fontAscent * Math.sin(angle), top: tx[5]! - fontAscent * Math.cos(angle), fontHeight, angle };
}

/** pdf.js scales a run to its PDF width unless it is one glyph drawn unstretched. */
function shouldScaleText(item: PageTextItem): boolean {
  if (item.str.length > 1) return true;
  if (item.str === " ") return false;
  const [a = 1, b = 0, c = 0, d = 1] = item.transform;
  if (a === d) return false;
  const big = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  const small = Math.min(...[a, b, c, d].map(Math.abs).filter((v) => v > 0));
  return big / small > 1.5;
}

let measureContext: CanvasRenderingContext2D | null | undefined;
let measureFont = "";

/** A canvas never added to the page: 0x0 so it measures text and holds no bitmap. */
function context(): CanvasRenderingContext2D | null {
  if (measureContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = 0;
    canvas.height = 0;
    measureContext = canvas.getContext("2d");
  }
  return measureContext;
}

function setMeasureFont(ctx: CanvasRenderingContext2D, font: string): void {
  if (measureFont !== font) {
    ctx.font = font;
    measureFont = font;
  }
}

const ascents = new Map<string, number>();

/** The share of `family`'s height above the baseline, as pdf.js measured it. */
function fontAscent(family: string): number {
  const cached = ascents.get(family);
  if (cached !== undefined) return cached;
  const ctx = context();
  let ratio = DEFAULT_FONT_ASCENT;
  if (ctx) {
    setMeasureFont(ctx, `30px ${family}`);
    const metrics = ctx.measureText("");
    const ascent = metrics.fontBoundingBoxAscent;
    const descent = Math.abs(metrics.fontBoundingBoxDescent);
    if (ascent) ratio = ascent / (ascent + descent);
  }
  ascents.set(family, ratio);
  return ratio;
}

let minFontSize: number | undefined;

/** The browser's smallest font size; above 1 the spans are drawn larger and scaled back down. */
function minimumFontSize(): number {
  if (minFontSize !== undefined) return minFontSize;
  const div = document.createElement("div");
  div.style.cssText = "opacity:0;position:absolute;line-height:1;font-size:1px";
  div.textContent = "X";
  document.body.append(div);
  minFontSize = div.getBoundingClientRect().height || 1;
  div.remove();
  return minFontSize;
}

/**
 * Lays `items` out in `container` for `viewport` and returns one span per
 * item, in order; a span with no text is not put in the layer. The container
 * follows `--scale-factor`, so a zoom only resets that (`rescaleTextLayer`).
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
  const minSize = minimumFontSize();
  const scale = viewport.scale * (globalThis.devicePixelRatio || 1);
  const ctx = context();
  const fragment = document.createDocumentFragment();
  const spans = items.map((item) => {
    const span = document.createElement("span");
    span.setAttribute("role", "presentation");
    span.textContent = item.str;
    const family = item.fontFamily ?? DEFAULT_FONT_FAMILY;
    const { left, top, fontHeight, angle } = textRunPlacement(item, viewBox, fontAscent(family));
    span.style.left = `${((100 * left) / (pageWidth || 1)).toFixed(2)}%`;
    span.style.top = `${((100 * top) / (pageHeight || 1)).toFixed(2)}%`;
    span.style.fontSize = `calc(var(--scale-factor) * ${(minSize * fontHeight).toFixed(2)}px)`;
    span.style.fontFamily = family;
    let transform = minSize > 1 ? `scale(${1 / minSize})` : "";
    if (item.str && ctx && shouldScaleText(item) && item.width) {
      setMeasureFont(ctx, `${(fontHeight * scale).toFixed(2)}px ${family}`);
      const natural = ctx.measureText(item.str).width;
      if (natural > 0) transform = `scaleX(${(item.width * scale) / natural}) ${transform}`;
    }
    if (angle) transform = `rotate(${angle * (180 / Math.PI)}deg) ${transform}`;
    if (transform.trim()) span.style.transform = transform.trim();
    if (item.str) fragment.append(span);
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
