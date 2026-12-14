export interface GlyphBox { left: number; top: number; right: number; bottom: number }

/** Below this many glyphs a run is read in full; a search saves nothing. */
const SHORT_RUN = 8;

function centreInside(box: GlyphBox, glyph: GlyphBox): boolean {
  if (Math.min(box.right, glyph.right) <= Math.max(box.left, glyph.left)) return false;
  if (Math.min(box.bottom, glyph.bottom) <= Math.max(box.top, glyph.top)) return false;
  if (glyph.right - glyph.left <= 0 || glyph.bottom - glyph.top <= 0) return false;
  const x = (glyph.left + glyph.right) / 2;
  const y = (glyph.top + glyph.bottom) / 2;
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

const centreX = (glyph: GlyphBox) => (glyph.left + glyph.right) / 2;

/**
 * Indexes of a run's glyphs whose centre lies in `box`. `measure(i)` reads
 * glyph i's rect, a layout read each, so the caller caches it. A run laid out
 * left to right on one line is binary searched for the glyphs between the
 * box's edges; a vertical, right-to-left or short run is read in full.
 */
export function glyphsInBox(count: number, measure: (index: number) => GlyphBox, box: GlyphBox): number[] {
  const hits: number[] = [];
  const check = (from: number, to: number) => {
    for (let i = from; i <= to; i++) if (centreInside(box, measure(i))) hits.push(i);
    return hits;
  };
  if (count < SHORT_RUN) return check(0, count - 1);
  const first = measure(0);
  const last = measure(count - 1);
  const oneLine = Math.abs((first.top + first.bottom) / 2 - (last.top + last.bottom) / 2) < (first.bottom - first.top) / 2;
  if (!oneLine || centreX(last) <= centreX(first)) return check(0, count - 1);
  // First glyph with its centre at or past the box's left edge.
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (centreX(measure(mid)) < box.left) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;
  // First glyph with its centre past the box's right edge.
  hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (centreX(measure(mid)) <= box.right) lo = mid + 1;
    else hi = mid;
  }
  return check(from, lo - 1);
}
