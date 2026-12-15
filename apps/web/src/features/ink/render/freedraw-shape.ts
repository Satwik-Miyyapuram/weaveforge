// The stroke-shape knobs passed to the Rust freedraw outline
// (`crates/wf-ink/src/freedraw.rs`, called as `freedrawPath` and
// `inkFreedrawPath` through `readyCore()`), and the view-dependent detail.

/**
 * The stroke-shape knobs of the ink tuning (`ink.tuning` in the workspace
 * settings), freehand renderer only. At the defaults the outline is the pen's
 * (`wf_ink::freedraw`). `thinning` applies to a real pen only (the mouse keeps a
 * constant width); `pressureGamma` and `minWidth` reshape the pen's pressure as
 * `max(minWidth, p) ** pressureGamma`; the tapers are perfect-freehand's, in
 * the stroke's own units, 0 for none.
 */
export interface FreedrawShape {
  thinning: number;
  smoothing: number;
  streamline: number;
  taperStart: number;
  taperEnd: number;
  pressureGamma: number;
  minWidth: number;
  /**
   * How much finer than true size the view shows the page (zoomDetail); every
   * cleanup distance (merge, smoothing, corners, outline spacing) is divided
   * by it. Absent, 1.
   */
  detail?: number;
}

export const DEFAULT_FREEDRAW_SHAPE: Readonly<FreedrawShape> = Object.freeze({
  thinning: 0.6,
  smoothing: 0.5,
  streamline: 0.15,
  taperStart: 0,
  taperEnd: 0,
  pressureGamma: 1,
  minWidth: 0,
});

/** A cache key for a shape: equal keys draw equal outlines. */
export function freedrawShapeKey(shape: FreedrawShape = DEFAULT_FREEDRAW_SHAPE): string {
  return [
    shape.thinning, shape.smoothing, shape.streamline, shape.taperStart,
    shape.taperEnd, shape.pressureGamma, shape.minWidth, shape.detail ?? 1,
  ].join(",");
}

/** CSS px per unit when a unit (0.1 mm) is drawn its true size. */
const TRUE_SIZE_SCALE = 96 / 254;

/**
 * How much finer than true size a view at `viewScale` (CSS px per unit) shows
 * the page: 1 up to true size, then in quarter-octave steps (at most 19 %
 * short of the zoom), so a zoom drag rebuilds the outlines a few times rather
 * than every frame; at most 8. Zoomed in, a hand writes smaller on the page;
 * every cleanup distance is divided by this, so it holds in screen px and the
 * letters keep their detail at any zoom.
 */
export function zoomDetail(viewScale: number): number {
  const x = viewScale / TRUE_SIZE_SCALE;
  if (!(x > 1)) return 1;
  return Math.min(8, 2 ** (Math.floor(4 * Math.log2(x) + 1e-9) / 4));
}

const zoomedShapes = new WeakMap<FreedrawShape, Map<number, FreedrawShape>>();

/** `shape` with the view's detail, the same object per detail step so caches keyed by identity hold. */
export function zoomedShape(shape: FreedrawShape | undefined, viewScale: number): FreedrawShape | undefined {
  const detail = zoomDetail(viewScale);
  if (detail === 1) return shape;
  const base = shape ?? DEFAULT_FREEDRAW_SHAPE;
  let byDetail = zoomedShapes.get(base);
  if (!byDetail) {
    byDetail = new Map();
    zoomedShapes.set(base, byDetail);
  }
  let zoomed = byDetail.get(detail);
  if (!zoomed) {
    zoomed = { ...base, detail };
    byDetail.set(detail, zoomed);
  }
  return zoomed;
}
