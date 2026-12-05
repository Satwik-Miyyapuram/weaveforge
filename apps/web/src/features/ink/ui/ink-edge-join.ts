export interface EdgePoint {
  x: number;
  y: number;
}

/** Where a stroke split at a page break picks up again (§ink-page edge split).
 *  When pages abut, the point the pen left the old sheet is on the new sheet's
 *  top or bottom edge, and the new stroke must start there — not at the pen's
 *  first sample inside the new page — or the piece between is never drawn. */
export function joinPoint(
  exitAt: EdgePoint | null,
  box: { top: number; bottom: number },
  tolerance = 1.5,
): EdgePoint | null {
  if (!exitAt) return null;
  if (!Number.isFinite(exitAt.y)) return null;
  const onTop = Number.isFinite(box.top) && Math.abs(exitAt.y - box.top) <= tolerance;
  const onBottom = Number.isFinite(box.bottom) && Math.abs(exitAt.y - box.bottom) <= tolerance;
  return onTop || onBottom ? exitAt : null;
}

/** One pen sample, as the capture reads it. */
export interface EdgeSample {
  pointerId: number;
  pointerType: string;
  pressure: number;
  clientX: number;
  clientY: number;
  timeStamp: number;
}

/** The samples of the move that leaves the sheet, ending on its edge.
 *  The lift adds no point, so without these the stroke would end at the
 *  previous move, short of the edge, and leave a gap before the next sheet's
 *  piece. Samples are kept up to the first one off the sheet; the crossing
 *  `at` closes the stroke, with the dispatched event's pointer and time. */
export function samplesToEdge(
  samples: readonly EdgeSample[],
  box: { top: number; bottom: number },
  at: EdgePoint,
  event: EdgeSample,
): EdgeSample[] {
  const out: EdgeSample[] = [];
  for (const s of samples) {
    if (s.clientY < box.top || s.clientY > box.bottom) break;
    out.push(copy(s, s.clientX, s.clientY));
  }
  out.push(copy(event, at.x, at.y));
  return out;
}

/** A plain copy: a platform event's fields are prototype getters. */
function copy(s: EdgeSample, x: number, y: number): EdgeSample {
  return {
    pointerId: s.pointerId,
    pointerType: s.pointerType,
    pressure: s.pressure,
    clientX: x,
    clientY: y,
    timeStamp: s.timeStamp,
  };
}
