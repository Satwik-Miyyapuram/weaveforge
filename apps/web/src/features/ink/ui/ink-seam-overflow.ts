/**
 * A flowing note is one continuous surface, and the seams between its sheets
 * are guides only. A stroke stays on the sheet it started on, even past that
 * sheet's bottom or top; the part past the edge is drawn on the sheet beside
 * it, shifted into that sheet's own space. Each sheet clips its own drawing,
 * so the two halves meet on the seam.
 *
 * Results are cached by the decoded arrays, so a sheet whose neighbours did
 * not change gets the same array back and its memoised canvas does not redraw.
 */

import type { InkStroke } from "@weaveforge/core";

const EMPTY: readonly InkStroke[] = [];

// Per source page: its strokes past the bottom (shifted up by a sheet) and
// past the top (shifted down), keyed by the sheet height they were cut for.
const parts = new WeakMap<readonly InkStroke[], Map<string, readonly InkStroke[]>>();
const pairs = new WeakMap<readonly InkStroke[], WeakMap<readonly InkStroke[], readonly InkStroke[]>>();

function part(strokes: readonly InkStroke[] | undefined, height: number, below: boolean): readonly InkStroke[] {
  if (!strokes || strokes.length === 0) return EMPTY;
  const key = `${below ? "b" : "t"}${height}`;
  let byKey = parts.get(strokes);
  const hit = byKey?.get(key);
  if (hit) return hit;
  const dy = below ? -height : height;
  const past = (y: number) => (below ? y > height : y < 0);
  const out = strokes
    .filter((s) => s.points.some((v, i) => i % 2 === 1 && past(v)))
    .map((s) => ({ ...s, points: s.points.map((v, i) => (i % 2 === 1 ? v + dy : v)) }));
  const result = out.length === 0 ? EMPTY : out;
  if (!byKey) parts.set(strokes, (byKey = new Map()));
  byKey.set(key, result);
  return result;
}

/** `a` then `b`, one array per pair, so the same inputs give the same output. */
function joined(a: readonly InkStroke[], b: readonly InkStroke[]): readonly InkStroke[] {
  if (b.length === 0) return a;
  if (a.length === 0) return b;
  let byB = pairs.get(a);
  const hit = byB?.get(b);
  if (hit) return hit;
  const out = [...a, ...b];
  if (!byB) pairs.set(a, (byB = new WeakMap()));
  byB.set(b, out);
  return out;
}

/** The neighbours' strokes that reach onto sheet `index`, in its own space. */
export function seamOverflowInto(
  strokesMap: ReadonlyMap<number, readonly InkStroke[]> | undefined,
  index: number,
  height: number,
): readonly InkStroke[] {
  if (!strokesMap) return EMPTY;
  return joined(part(strokesMap.get(index - 1), height, true), part(strokesMap.get(index + 1), height, false));
}

/** A sheet's own strokes, then what comes over its seams: positions in `own` stay put. */
export function withSeamOverflow(
  own: readonly InkStroke[] | undefined,
  overflow: readonly InkStroke[],
): readonly InkStroke[] | undefined {
  return overflow.length === 0 ? own : joined(own ?? EMPTY, overflow);
}

/** Sheet `index` of a flowing note with what comes over its seams, as print and export draw it. */
export function sheetStrokesWithOverflow(
  sheets: readonly { strokes: readonly InkStroke[] }[],
  index: number,
  height: number,
): readonly InkStroke[] {
  const map = new Map(sheets.map((sheet, i) => [i, sheet.strokes] as const));
  return withSeamOverflow(sheets[index]?.strokes, seamOverflowInto(map, index, height)) ?? EMPTY;
}

/** Whether the last sheet holds ink: then a blank sheet follows it, so the note grows as it is written on. */
export function wantsSheetAfter(strokes: readonly InkStroke[] | undefined): boolean {
  return (strokes?.length ?? 0) > 0;
}

/**
 * How many sheets of a flowing note print: the blank sheets kept at the end
 * to write on are left out (no ink, its own or over a seam, and no text), but
 * the first sheet always prints.
 */
export function printedSheetCount(
  sheets: readonly { strokes: readonly InkStroke[] }[],
  texts: readonly string[],
  height: number,
): number {
  let n = sheets.length;
  while (n > 1 && !texts[n - 1]?.trim() && sheetStrokesWithOverflow(sheets, n - 1, height).length === 0) n -= 1;
  return Math.max(n, 1);
}
