/**
 * The page's text layer, built by PDF.js's own `TextLayer`.
 *
 * Copied from the reader implementation in `extra stuff to add/` that gets
 * selection right. The layer used to be hand-placed: one span per run, at a
 * position and font size computed here from the run's transform. That is a
 * second implementation of PDF.js's own layout, and it disagreed with the
 * glyphs on every page — selection ran wide of the words, a citation's
 * underline sat beside its number. `TextLayer` measures each run against the
 * font it is drawn in and scales the span to the width the glyphs actually
 * take, which is what makes the invisible text lie over the visible text.
 *
 * Link boxes are measured against that same layout: the characters under a
 * `/Link` are found with DOM `Range` rectangles, never by dividing a run's
 * width by its character count.
 */
import type { PageViewport, TextLayer } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import type { PdfLink } from "@weaveforge/core";
import type { PdfLib } from "@/lib/parts";
import type { PageTextItem } from "@weaveforge/wasm";

/**
 * `lib` is the loaded pdf.js, passed in rather than imported: the bundle is a
 * megabyte and `loadPdfLib` is what keeps it off the first paint.
 */
export function createPdfTextLayer(
  lib: PdfLib,
  container: HTMLElement,
  content: TextContent,
  viewport: PageViewport,
): TextLayer {
  container.classList.add("pdf-text-content");
  // pdf.js 4.x reads `--scale-factor`; the layer's own `setLayerDimensions`
  // sizes the container and stamps its rotation.
  container.style.setProperty("--scale-factor", String(viewport.scale));
  container.style.setProperty("--scale-round-x", "0.01px");
  container.style.setProperty("--scale-round-y", "0.01px");
  return new lib.TextLayer({ container, textContentSource: content, viewport });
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
 * it must be rebuilt. pdf.js 4.x places and sizes every word by
 * `--scale-factor`, so the layer follows the new value. A rebuild measures
 * every glyph again (about 150-200 ms a page), which is what made a pane
 * resize lag with several readers open.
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

function containsCharacter(link: Box, glyph: Box): boolean {
  if (!intersects(link, glyph)) return false;
  const width = glyph.right - glyph.left;
  const height = glyph.bottom - glyph.top;
  if (width <= 0 || height <= 0) return false;
  const x = (glyph.left + glyph.right) / 2;
  const y = (glyph.top + glyph.bottom) / 2;
  return x >= link.left && x <= link.right && y >= link.top && y <= link.bottom;
}

// Measure character boundaries in PDF.js's actual DOM layout. Never infer an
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
  const glyphCache = new Map<number, { start: number; end: number; box: DOMRect }[]>();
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
      if (!run.node || run.node.nodeType !== Node.TEXT_NODE || !run.item.str.trim() || !run.box || !intersects(box, run.box)) return;
      let glyphs = glyphCache.get(index);
      if (!glyphs) {
        glyphs = [];
        const range = document.createRange();
        let offset = 0;
        for (const character of run.item.str) {
          range.setStart(run.node, offset);
          range.setEnd(run.node, offset + character.length);
          glyphs.push({ start: offset, end: offset + character.length, box: range.getBoundingClientRect() });
          offset += character.length;
        }
        glyphCache.set(index, glyphs);
      }
      let active: { start: number; end: number } | null = null;
      for (const glyph of glyphs) {
        if (containsCharacter(box, glyph.box)) {
          if (active && active.end === run.start + glyph.start) active.end = run.start + glyph.end;
          else {
            active = { start: run.start + glyph.start, end: run.start + glyph.end };
            ranges.push(active);
          }
        } else active = null;
      }
    });
    return { ...link, textRanges: ranges };
  });
}

interface TextRun { str: string; transform: number[]; width?: number }

function isTextRun(raw: unknown): raw is TextRun {
  const it = raw as Partial<TextRun>;
  return typeof it.str === "string" && Array.isArray(it.transform);
}

/**
 * Indexes, among the page's text runs, of the runs that can reach a link box.
 * A run's box is drawn generously around its origin (its width plus two font
 * heights each way), so a rotated or skewed run is never wrongly dropped; it
 * only saves laying out the page's other runs.
 */
export function linkCandidateItems(
  content: { items: readonly unknown[] },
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
  content.items.filter(isTextRun).forEach((run, index) => {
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
export async function measurePdfLinks(
  lib: PdfLib,
  content: TextContent,
  viewport: PageViewport,
  items: readonly PageTextItem[],
  links: readonly PdfLink[],
): Promise<PdfLink[]> {
  if (!links.length) return [...links];
  const picked = linkCandidateItems(content, viewport, links);
  const runs = content.items.filter(isTextRun);
  const shell = document.createElement("div");
  shell.className = "pdf-measure-shell";
  shell.setAttribute("aria-hidden", "true");
  shell.style.width = `${viewport.width}px`;
  shell.style.height = `${viewport.height}px`;
  const host = document.createElement("div");
  shell.append(host);
  document.body.append(shell);
  let layer: TextLayer | undefined;
  try {
    if (runs.length !== items.length) throw new Error("PDF text items and layout nodes do not match.");
    const nearLinks = { ...content, items: picked.map((index) => runs[index]) } as TextContent;
    layer = createPdfTextLayer(lib, host, nearLinks, viewport);
    await layer.render();
    if (layer.textDivs.length !== picked.length || layer.textContentItemsStr.some((str, k) => str !== items[picked[k]!]?.str)) {
      throw new Error("PDF text items and layout nodes do not match.");
    }
    const divs: (HTMLElement | undefined)[] = new Array(items.length);
    picked.forEach((index, k) => { divs[index] = layer!.textDivs[k]; });
    return measureLinkTextRanges(shell, divs, items, links, viewport);
  } finally {
    layer?.cancel();
    shell.remove();
  }
}
