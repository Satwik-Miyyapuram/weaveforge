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

/** Whether any of `strokes` passes within `radius` (plus half its nib) of `at`. */
function touches(strokes: readonly InkStroke[], at: { x: number; y: number }, radius: number): boolean {
  return strokes.some((s) => {
    const reach = radius + s.width / 2;
    const p = s.points;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const ax = p[i]!;
      const ay = p[i + 1]!;
      const bx = p[i + 2] ?? ax;
      const by = p[i + 3] ?? ay;
      const dx = bx - ax;
      const dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((at.x - ax) * dx + (at.y - ay) * dy) / len));
      if (Math.hypot(at.x - (ax + t * dx), at.y - (ay + t * dy)) <= reach) return true;
    }
    return false;
  });
}

/**
 * The sheet whose stroke an eraser at `at` (sheet `index`'s space) touches when
 * that stroke only runs over `index`'s seam from a neighbour: the eraser then
 * works on that sheet. `null` when it touches `index`'s own ink, or nothing.
 */
export function seamOwnerAt(
  strokesMap: ReadonlyMap<number, readonly InkStroke[]> | undefined,
  index: number,
  at: { x: number; y: number },
  radius: number,
  height: number,
): number | null {
  if (!strokesMap || touches(strokesMap.get(index) ?? EMPTY, at, radius)) return null;
  if (touches(part(strokesMap.get(index - 1), height, true), at, radius)) return index - 1;
  if (touches(part(strokesMap.get(index + 1), height, false), at, radius)) return index + 1;
  return null;
}

/**
 * The sheet an eraser at `at` (sheet `index`'s space, maybe past its edges)
 * should work on, as on one continuous surface: the sheet it is over, or the
 * owner of the overflow it touches there. `null` when that is `index` itself.
 */
export function eraserSheetAt(
  strokesMap: ReadonlyMap<number, readonly InkStroke[]> | undefined,
  index: number,
  at: { x: number; y: number },
  radius: number,
  height: number,
  pageCount: number,
): number | null {
  const over = Math.max(0, Math.min(pageCount - 1, index + Math.floor(at.y / height)));
  const local = { x: at.x, y: at.y - (over - index) * height };
  const owner = seamOwnerAt(strokesMap, over, local, radius, height) ?? over;
  return owner === index ? null : owner;
}

/** Whether a sheet's strokes run past its bottom: on the last sheet, a sheet must follow. */
export function reachesPastBottom(strokes: readonly InkStroke[] | undefined, height: number): boolean {
  return part(strokes, height, true).length > 0;
}
