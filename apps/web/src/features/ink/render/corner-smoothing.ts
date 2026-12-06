/**
 * Takes the shake out of a stroke's points without rounding its corners.
 *
 * A point where the path turns by more than CORNER_DEGREES (measured between the
 * nearest points at least CORNER_SPAN units away on either side, so a fast pen's dense
 * samples do not turn hand shake into corners) is a corner and stays exactly where it was
 * drawn, as do both ends. Every other point becomes the mean of the points within
 * SMOOTHING_SPAN units of it along the path, weighted down linearly with distance
 * and stopping at a corner. Measured along the path rather than by sample count,
 * so a slow pen's dense samples are smoothed over the same length as a fast pen's
 * sparse ones, and their jitter does not survive as a wobble. This lets the freehand outline run
 * with a low streamline, which reaches into corners, while a shaky circle still
 * draws round. `pinned` marks more points that stay put: the corners a sparse
 * stroke had before it was filled in (hermite-densify.ts), which a span of
 * CORNER_SPAN filled points is too short to see. `detail` (zoomDetail) divides both
 * spans, so a zoomed-in hand's small letters are not smoothed away.
 */

export const CORNER_DEGREES = 50;
const CORNER_SPAN = 10;
/** 1 mm: a handwritten loop 2.4 mm across keeps its size within a tenth of a millimetre. */
const SMOOTHING_SPAN = 10;

export function smoothKeepingCorners(points: number[][], pinned?: readonly boolean[], detail = 1): number[][] {
  const n = points.length;
  if (n < 3) return points;
  const span = SMOOTHING_SPAN / detail;
  const fixed = cornerMask(points, CORNER_SPAN / detail);
  pinned?.forEach((pin, i) => {
    if (pin) fixed[i] = true;
  });
  const along = [0];
  for (let i = 1; i < n; i++) {
    along.push(along[i - 1]! + Math.hypot(points[i]![0]! - points[i - 1]![0]!, points[i]![1]! - points[i - 1]![1]!));
  }
  const out = points.slice();
  for (let i = 1; i < n - 1; i++) {
    if (fixed[i]) continue;
    let sx = points[i]![0]!;
    let sy = points[i]![1]!;
    let sw = 1;
    for (const step of [-1, 1]) {
      for (let j = i + step; j >= 0 && j < n; j += step) {
        const w = 1 - Math.abs(along[j]! - along[i]!) / span;
        if (w <= 0) break;
        sx += w * points[j]![0]!;
        sy += w * points[j]![1]!;
        sw += w;
        if (fixed[j]) break;
      }
    }
    out[i] = [sx / sw, sy / sw];
  }
  return out;
}

/** The turn, in degrees, from p→q to q→r; 0 when either is empty. */
export function turnDegrees(p: readonly number[], q: readonly number[], r: readonly number[]): number {
  const ax = q[0]! - p[0]!;
  const ay = q[1]! - p[1]!;
  const bx = r[0]! - q[0]!;
  const by = r[1]! - q[1]!;
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (!(lengths > 0)) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / lengths))) * 180) / Math.PI;
}

/** True at each point where the drawn path turns sharply. */
function cornerMask(points: number[][], cornerSpan: number): boolean[] {
  const n = points.length;
  const mask = new Array<boolean>(n).fill(false);
  const apart = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
  for (let i = 1; i < n - 1; i++) {
    const q = points[i]!;
    let back = i - 1;
    while (back > 0 && apart(points[back]!, q) < cornerSpan) back--;
    let ahead = i + 1;
    while (ahead < n - 1 && apart(points[ahead]!, q) < cornerSpan) ahead++;
    if (apart(points[back]!, q) < CORNER_SPAN || apart(points[ahead]!, q) < cornerSpan) continue;
    if (turnDegrees(points[back]!, q, points[ahead]!) > CORNER_DEGREES) mask[i] = true;
  }
  return mask;
}
