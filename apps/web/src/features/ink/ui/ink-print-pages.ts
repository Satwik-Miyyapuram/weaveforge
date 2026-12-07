/**
 * The ink note on paper: every page on its own sheet, each with only its own
 * text, figures and ink.
 *
 * The DOM is read through the root the caller hands in, never through
 * `document`: a kept-alive tab or a split keeps several ink hosts mounted, and a
 * global lookup printed the first-mounted note's text under this note's ink.
 */

import type { InkPrintDocument, InkPrintFigure, InkPrintPageSize } from "@weaveforge/wasm";

import { readyCore } from "@/lib/rust-core";

/** What every sheet of one print shares. */
export type InkPrintShared = Omit<InkPrintDocument, "underlayHtml" | "figures" | "inkUrl" | "inkExtent" | "paper">;

/** One page's own layers. */
export interface InkPrintPageLayers {
  underlayHtml: string;
  figures: InkPrintFigure[];
  inkUrl?: string;
  /** How far the ink reaches past the page, when it does (see {@link inkExtent}). */
  inkExtent?: InkPrintPageSize;
  paper: string;
}

/**
 * How far `strokes` reach, in page units, when they run past the page's right
 * or bottom edge (half the nib included); `undefined` when they stay on it. The
 * print gives such a page more sheets rather than cut the ink at the edge. A
 * `flowing` note's sheets are one surface cut at the seams: ink past a sheet's
 * bottom prints on the next sheet, so only the right edge counts.
 */
export function inkExtent(
  strokes: readonly { points: readonly number[]; width: number }[],
  pageSize: InkPrintPageSize,
  flowing = false,
): InkPrintPageSize | undefined {
  let width = pageSize.width;
  let height = pageSize.height;
  for (const stroke of strokes) {
    const half = stroke.width / 2;
    for (let i = 0; i + 1 < stroke.points.length; i += 2) {
      width = Math.max(width, stroke.points[i]! + half);
      height = Math.max(height, stroke.points[i + 1]! + half);
    }
  }
  if (flowing) height = pageSize.height;
  return width > pageSize.width || height > pageSize.height ? { width, height } : undefined;
}

/**
 * Page `pageIndex`'s rendered text inside `root`: the live page's (its fences
 * already upgraded) before its static slot. No root, nothing: never the whole
 * document.
 */
export function findPageUnderlay(
  root: ParentNode | null | undefined,
  pageIndex: number,
): Element | null {
  if (!root) return null;
  return (
    root.querySelector(`.ink-page-live[data-page="${pageIndex}"] .ink-sheet-text-underlay`) ??
    root.querySelector(`.ink-page[data-page="${pageIndex}"] .ink-sheet-text-underlay`)
  );
}

/** The page's text as markup: the sheet's own when it is in `root`, else `text` rendered afresh. */
export function pageUnderlayHtml(
  root: ParentNode | null | undefined,
  pageIndex: number,
  text: string,
  render: (text: string) => string,
): string {
  const shown = findPageUnderlay(root, pageIndex);
  if (shown) return shown.innerHTML;
  return text.trim() ? render(text) : "";
}

/**
 * The screen's font for the printed text. The print frame has none of the
 * app's root classes or theme attributes, so the theme's font never reaches it
 * and the text fell back to the frame's default serif. A family that could
 * break out of the rule is dropped.
 */
export function screenFontSheet(fontFamily: string): { text: string } {
  const family = fontFamily.trim();
  if (!family || /[;{}<>]/.test(family)) return { text: "" };
  return { text: `.ink-print-page .ink-sheet-text-underlay { font-family: ${family}; }` };
}

function bodyOf(html: string): string {
  const start = html.indexOf("<body>");
  const end = html.lastIndexOf("</body>");
  return start === -1 || end === -1 ? "" : html.slice(start + "<body>".length, end).trim();
}

/**
 * One print document for all `pages`: each page is built by the one-page
 * `inkPrintDocument`, and their sheets are set one after another in the first
 * page's document, which already breaks the paper after each.
 */
export function inkPrintPagesDocument(
  shared: InkPrintShared,
  pages: readonly InkPrintPageLayers[],
): string {
  const docs = pages.map((page) => readyCore().inkPrintDocument({ ...shared, ...page }));
  if (docs.length <= 1) return docs[0] ?? "";
  const first = docs[0]!;
  const bodyStart = first.indexOf("<body>") + "<body>".length;
  const bodyEnd = first.lastIndexOf("</body>");
  return (
    first.slice(0, bodyStart) +
    "\n" +
    docs.map(bodyOf).join("\n") +
    "\n" +
    first.slice(bodyEnd)
  );
}
