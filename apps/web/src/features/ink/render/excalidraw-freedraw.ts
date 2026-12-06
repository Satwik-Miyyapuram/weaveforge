/*
 * Copied from Excalidraw (https://github.com/excalidraw/excalidraw), MIT License,
 * Copyright (c) 2020 Excalidraw.
 *   Tag:    v0.18.1
 *   Commit: a2ec2889babf7d2295469c6d90ebe77fae57df84
 *   File:   packages/excalidraw/renderer/renderElement.ts
 *           (getFreeDrawSvgPath, med, TO_FIXED_PRECISION, getSvgPathFromStroke)
 *
 * The options and the path function are Excalidraw's, unchanged. The only edits:
 * the element argument is a plain object of the fields the function reads, and
 * the types are kept in the signature, and index reads carry non-null assertions,
 * and an optional `overrides` argument replaces options (INK_FREEDRAW, below).
 *
 * MIT License
 *
 * Copyright (c) 2020 Excalidraw
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { getStroke, type StrokeOptions } from "perfect-freehand";
import { CORNER_DEGREES, smoothKeepingCorners, turnDegrees } from "./corner-smoothing";
import { densifyHermite } from "./hermite-densify";

/** The fields of an Excalidraw freedraw element that the path function reads. */
export interface FreedrawElement {
  points: number[][];
  pressures: number[];
  strokeWidth: number;
  simulatePressure: boolean;
  lastCommittedPoint: unknown;
}

export function getFreeDrawSvgPath(element: FreedrawElement, overrides?: Partial<StrokeOptions>) {
  const inputPoints = element.simulatePressure
    ? element.points
    : element.points.length
    ? element.points.map(([x, y], i) => [x, y, element.pressures[i]])
    : [[0, 0, 0.5]];

  // Consider changing the options for simulated pressure vs real pressure
  const options: StrokeOptions = {
    simulatePressure: element.simulatePressure,
    size: element.strokeWidth * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    easing: (t) => Math.sin((t * Math.PI) / 2), // https://easings.net/#easeOutSine
    last: !!element.lastCommittedPoint, // LastCommittedPoint is added on pointerup
    ...overrides,
  };

  return getSvgPathFromStroke(getStroke(inputPoints as number[][], options));
}

function med(A: number[], B: number[]) {
  return [(A[0]! + B[0]!) / 2, (A[1]! + B[1]!) / 2];
}

// Trim SVG path data so number are each two decimal points. This
// improves SVG exports, and prevents rendering errors on points
// with long decimals.
const TO_FIXED_PRECISION = /(\s?[A-Z]?,?-?[0-9]*\.[0-9]{0,2})(([0-9]|e|-)*)/g;

function getSvgPathFromStroke(points: number[][]): string {
  if (!points.length) {
    return "";
  }

  const max = points.length - 1;

  return points
    .reduce(
      (acc, point, i, arr) => {
        if (i === max) {
          acc.push(point, med(point, arr[0]!), "L", arr[0], "Z");
        } else {
          acc.push(point, med(point, arr[i + 1]!));
        }
        return acc;
      },
      ["M", points[0], "Q"],
    )
    .join(" ")
    .replace(TO_FIXED_PRECISION, "$1");
}

/**
 * Our ink's freedraw options, the one place they are tuned. The target is
 * OneNote's pen, measured by replaying one SendInput stroke file into OneNote
 * and into the app: its body is about 1.32 times the nominal width at every
 * speed and sample spacing (Pen 0.25 mm drew 2.5 device px for 1.89 nominal).
 *
 * Mouse (simulated pressure): Excalidraw's thinning 0.6 made the width depend
 * on sample spacing relative to size, so a thin pen at pointer speed saturated
 * to half its width. Thinning 0 draws a constant width equal to `size`.
 * Real pen: Excalidraw's thinning 0.6, so pressure still sets the width; at
 * pressure 0.5 the radius is size * sin(pi / 4), so the size is scaled down by
 * sqrt 2 to draw the mouse's width at mid pressure.
 */
export const INK_FREEDRAW = {
  /** OneNote's drawn body width over the nominal pen width. */
  widthRatio: 1.35,
  mouse: { thinning: 0, smoothing: 0.5, streamline: 0.15 },
  pen: { thinning: 0.6, smoothing: 0.5, streamline: 0.15 },
} as const;

/**
 * The stroke-shape knobs of the ink tuning (`ink.tuning` in the workspace
 * settings), freehand renderer only. At the defaults the outline is exactly
 * INK_FREEDRAW's pen. `thinning` applies to a real pen only (the mouse keeps a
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
   * How much finer than true size the view shows the page (zoomDetail); the
   * merge, smoothing and corner spans are divided by it. Absent, 1.
   */
  detail?: number;
}

export const DEFAULT_FREEDRAW_SHAPE: Readonly<FreedrawShape> = Object.freeze({
  thinning: INK_FREEDRAW.pen.thinning,
  smoothing: INK_FREEDRAW.pen.smoothing,
  streamline: INK_FREEDRAW.pen.streamline,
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
 * the page: 1 up to true size, then in steps of root two, so a zoom drag
 * rebuilds the outlines a few times rather than every frame; at most 8.
 * Zoomed in, a hand writes smaller on the page, and spans fixed in page units
 * would smooth its letters away.
 */
export function zoomDetail(viewScale: number): number {
  const x = viewScale / TRUE_SIZE_SCALE;
  if (!(x > 1)) return 1;
  return Math.min(8, 2 ** (Math.floor(2 * Math.log2(x) + 1e-9) / 2));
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

/**
 * The freedraw outline of a stroke `width` units wide, with INK_FREEDRAW's options and `shape`'s knobs.
 * Long spans are first filled along the stroke's Hermite curve (hermite-densify.ts),
 * so a stroke packed before 0.9.5 draws its curve, not straight chords between its
 * samples. Then the points are smoothed, corners kept (corner-smoothing.ts), so a low
 * streamline draws sharp corners without following every shake of the hand.
 * Samples a step or two apart are first merged into one (mergeClose): the curve
 * through such a pair turns in the gap between them and draws a kink.
 * `shape.detail` shrinks the merge, smoothing and corner spans for a zoomed-in view.
 */
export function inkFreedrawPath(
  points: number[][],
  pressures: number[],
  width: number,
  simulatePressure: boolean,
  last: boolean,
  shape: FreedrawShape = DEFAULT_FREEDRAW_SHAPE,
): string {
  const drawn = Math.max(0, width) * INK_FREEDRAW.widthRatio;
  const options: Partial<StrokeOptions> = {
    thinning: simulatePressure ? INK_FREEDRAW.mouse.thinning : shape.thinning,
    smoothing: shape.smoothing,
    streamline: shape.streamline,
    size: simulatePressure ? drawn : drawn / Math.SQRT2,
  };
  if (shape.taperStart > 0 || shape.taperEnd > 0) {
    options.start = { taper: shape.taperStart };
    options.end = { taper: shape.taperEnd };
  }
  const reshaped =
    simulatePressure || (shape.pressureGamma === 1 && shape.minWidth === 0)
      ? pressures
      : pressures.map((p) => Math.max(shape.minWidth, p) ** shape.pressureGamma);
  const twins = dropTwins(points, reshaped);
  const detail = shape.detail ?? 1;
  const kept = mergeClose(twins.points, twins.pressures, MERGE_SPAN / detail);
  if (!simulatePressure) kept.pressures = smoothPressures(kept.points, kept.pressures);
  const dense = densifyHermite(kept.points, kept.pressures);
  return getFreeDrawSvgPath(
    { points: smoothKeepingCorners(dense.points, dense.corners, detail), pressures: dense.pressures, strokeWidth: 0, simulatePressure, lastCommittedPoint: last ? [0, 0] : null },
    options,
  );
}

/**
 * A sample this close to the one before it is a repeat, not a move. Some
 * digitizers report every sample twice, or once more a tenth of a millimetre
 * aside, so every other step of the stroke is zero long. A curve fitted through
 * those pairs turns its whole tangent in the zero-length step and kinks there.
 */
const TWIN_SPAN = 1.01;

/** A step at least this long after a TWIN_SPAN one marks the pair as twins, not a slow pen. */
const TWIN_NEXT = 3;

/** Fewer twins than this are a corner or two of a short packed stroke, not a pen that sends pairs. */
const TWIN_MIN = 4;

/**
 * The stroke without repeats. A sample within TWIN_SPAN of the one before,
 * followed by a step of TWIN_NEXT or more, is a twin; when twins make up at
 * least a sixth of the steps and number TWIN_MIN or more, the pen sent pairs
 * and each twin is dropped.
 * A slow pen's short steps come in runs, and a packed stroke has a short step
 * only here and there, so both stay as they are.
 */
function dropTwins(points: number[][], pressures: number[]): { points: number[][]; pressures: number[] } {
  if (points.length < 3) return { points, pressures };
  const step = (a: number[], b: number[]) => Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
  const isTwin = (i: number) =>
    step(points[i - 1]!, points[i]!) < TWIN_SPAN && step(points[i]!, points[i + 1]!) >= TWIN_NEXT;
  let twins = 0;
  for (let i = 1; i < points.length - 1; i++) if (isTwin(i)) twins++;
  if (twins < TWIN_MIN || twins * 6 < points.length - 1) return { points, pressures };
  const kept: number[][] = [points[0]!];
  const keptPressures: number[] = [pressures[0]!];
  for (let i = 1; i < points.length; i++) {
    if (i < points.length - 1 && isTwin(i)) continue;
    kept.push(points[i]!);
    keptPressures.push(pressures[i]!);
  }
  return { points: kept, pressures: keptPressures };
}

/**
 * Samples closer than this to the first of their run are drawn as one point,
 * when the samples either side of the run are at least this far off. A fast pen
 * sends a sample, then one a unit or so on, then jumps 1 to 2 mm; the curve
 * through both makes the whole turn in that short gap and kinks. A slow pen's
 * samples are all this close, get no curve fill, and are left as they are, so
 * their corners stay put.
 */
const MERGE_SPAN = 2;

/**
 * The stroke with each lone run of samples within `span`, that does not turn
 * a corner, drawn as one point at their mean, with the run's last pressure. The stroke still starts and ends
 * where the pen did.
 */
function mergeClose(points: number[][], pressures: number[], span: number): { points: number[][]; pressures: number[] } {
  const apart = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) >= span;
  const merged: number[][] = [];
  const kept: number[] = [];
  for (let i = 0; i < points.length; ) {
    const first = points[i]!;
    let j = i + 1;
    while (j < points.length && !apart(points[j]!, first)) j++;
    const lone = j - i > 1 && (i === 0 || apart(points[i - 1]!, first)) && (j === points.length || apart(points[j - 1]!, points[j]!));
    // A sharp turn through the run is a corner the pen drew, not a stutter.
    const corner = lone && i > 0 && j < points.length && turnDegrees(points[i - 1]!, first, points[j]!) > CORNER_DEGREES;
    if (!lone || corner) {
      merged.push(first);
      kept.push(pressures[i]!);
      i++;
      continue;
    }
    let sx = 0;
    let sy = 0;
    for (let k = i; k < j; k++) {
      sx += points[k]![0]!;
      sy += points[k]![1]!;
    }
    merged.push([sx / (j - i), sy / (j - i)]);
    kept.push(pressures[j - 1]!);
    i = j;
  }
  if (merged.length > 0) {
    merged[0] = points[0]!;
    merged[merged.length - 1] = points[points.length - 1]!;
  }
  return { points: merged, pressures: kept };
}

/**
 * How far along the stroke, in units, a pressure is averaged with its
 * neighbours. A digitizer's pressure jumps a little from sample to sample; drawn
 * as is, a slow stroke's width wobbles. A hand changes its pressure over
 * millimetres, so 2 mm keeps the swell of a stroke and drops the jitter.
 */
const PRESSURE_SPAN = 20;

/** Each pressure as the mean of those within PRESSURE_SPAN along the stroke, nearer ones weighing more. */
function smoothPressures(points: number[][], pressures: number[]): number[] {
  const along = [0];
  for (let i = 1; i < points.length; i++) {
    along.push(along[i - 1]! + Math.hypot(points[i]![0]! - points[i - 1]![0]!, points[i]![1]! - points[i - 1]![1]!));
  }
  return pressures.map((_, i) => {
    let sum = 0;
    let weights = 0;
    for (let j = i; j >= 0 && along[i]! - along[j]! < PRESSURE_SPAN; j--) {
      const w = 1 - (along[i]! - along[j]!) / PRESSURE_SPAN;
      sum += w * pressures[j]!;
      weights += w;
    }
    for (let j = i + 1; j < points.length && along[j]! - along[i]! < PRESSURE_SPAN; j++) {
      const w = 1 - (along[j]! - along[i]!) / PRESSURE_SPAN;
      sum += w * pressures[j]!;
      weights += w;
    }
    return sum / weights;
  });
}

/**
 * True when a stroke's pressures carry no pen data: none at all, or every one
 * at the midpoint (to within one byte), which is what a mouse or touch sends.
 * Decided from the whole stroke, so a pen whose first sample happens to be at
 * 0.5 still draws with its pressure.
 */
export function isSimulatedPressure(pressures: ArrayLike<number>): boolean {
  for (let i = 0; i < pressures.length; i++) {
    if (Math.abs(pressures[i]! - 0.5) > 1 / 255) return false;
  }
  return true;
}

/**
 * A stroke from flat `x`, `y` arrays, for paper ink. `pressure` is the stored
 * byte per point (0-255). A pen stroke draws with it; with no pressure, or one
 * of the wrong length, every point is at the midpoint and the mouse options
 * apply. `last` is the same for the wet and the settled stroke.
 */
export function freedrawPath(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  width: number,
  last: boolean,
  pressure?: ArrayLike<number>,
  shape?: FreedrawShape,
): string {
  const count = Math.min(x.length, y.length);
  const real = pressure !== undefined && pressure.length === count;
  const points: number[][] = [];
  const pressures: number[] = [];
  for (let i = 0; i < count; i++) {
    points.push([x[i]!, y[i]!]);
    pressures.push(real ? pressure[i]! / 255 : 0.5);
  }
  return inkFreedrawPath(points, pressures, width, isSimulatedPressure(pressures), last, shape);
}
