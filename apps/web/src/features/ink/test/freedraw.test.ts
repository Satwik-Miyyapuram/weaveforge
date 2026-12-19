import assert from "node:assert/strict";
import { test } from "node:test";

import { readyCore, type RustCore } from "@/lib/rust-core";

import { DEFAULT_FREEDRAW_SHAPE, freedrawShapeKey, zoomDetail, zoomedShape } from "../render/freedraw-shape";

// The freedraw outline is Rust (crates/wf-ink/src/freedraw.rs), called through
// wasm. Its byte-for-byte goldens and the smoothing tests live in
// crates/wf-ink/tests; these check the behaviour callers rely on.

const freedrawPath = (...a: Parameters<RustCore["freedrawPath"]>) => readyCore().freedrawPath(...a);
const inkFreedrawPath = (...a: Parameters<RustCore["inkFreedrawPath"]>) => readyCore().inkFreedrawPath(...a);
const isSimulatedPressure = (p: ArrayLike<number>) => readyCore().isSimulatedPressure(p);

// Paper ink: `freedrawPath` takes the stored pressure bytes (0-255).

const PX = [0, 40, 90, 150, 220];
const PY = [0, 20, 10, 40, 30];

test("paper freehand with mid pressure, or none, is the mouse path", () => {
  const none = freedrawPath(PX, PY, 6, true);
  assert.equal(freedrawPath(PX, PY, 6, true, [128, 128, 128, 128, 128]), none);
  assert.equal(freedrawPath(PX, PY, 6, true, [127, 128, 128, 128, 128]), none);
  // A pressure list that does not match the points is treated as missing.
  assert.equal(freedrawPath(PX, PY, 6, true, [230, 230]), none);
});

test("paper freehand with real pressure draws the pen path from that pressure", () => {
  const bytes = [60, 120, 200, 240, 90];
  const d = freedrawPath(PX, PY, 6, true, bytes);
  assert.notEqual(d, freedrawPath(PX, PY, 6, true));
  assert.equal(
    d,
    inkFreedrawPath(
      PX.map((x, i) => [x, PY[i]!]),
      bytes.map((b) => b / 255),
      6,
      false,
      true,
    ),
  );
});

test("pressure is real once any sample leaves the midpoint, not only the first", () => {
  assert.equal(isSimulatedPressure([]), true);
  assert.equal(isSimulatedPressure([0.5, 0.5, 0.5]), true);
  assert.equal(isSimulatedPressure([128 / 255, 0.5]), true);
  assert.equal(isSimulatedPressure([0.5, 0.5, 0.8]), false);
  assert.equal(isSimulatedPressure([0.2]), false);
});

// A "V" whose corner sits at y = 100, sampled every 5 units like a quick pen stroke.
const V: number[][] = [
  ...Array.from({ length: 21 }, (_, i) => [i * 2.5, i * 5]),
  ...Array.from({ length: 20 }, (_, i) => [52.5 + i * 2.5, 95 - i * 5]),
];

function lowestY(d: string): number {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  return Math.max(...nums.filter((_, i) => i % 2 === 1));
}

test("the default ink reaches a sharp corner instead of rounding it off, mouse and pen", () => {
  for (const simulatePressure of [true, false]) {
    for (const width of [1, 2, 4]) {
      const d = inkFreedrawPath(V, V.map(() => 0.6), width, simulatePressure, true);
      assert.ok(lowestY(d) > 99.5, `width ${width}, ${simulatePressure ? "mouse" : "pen"}: tip at ${lowestY(d)}`);
    }
  }
});

/** One screen pixel at 100% zoom, in the stroke's 0.1 mm units (96 dpi). */
const SCREEN_PX = 254 / 96;

test("a sample the pen sent twice draws as one, so the curve keeps its tangents", () => {
  // A letter loop sampled about 1 mm apart, as a fast pen stores it, with every
  // other sample repeated, as the user's strokes held about a third of theirs.
  const loop: number[][] = [];
  for (let a = 0; a < 2 * Math.PI; a += 0.2) loop.push([Math.round(100 + 60 * Math.cos(a)), Math.round(100 + 40 * Math.sin(a))]);
  const twice = loop.flatMap((p, i) => (i % 2 ? [p, p] : [p]));
  const press = (pts: number[][]) => pts.map((_, i) => 0.3 + 0.002 * i);
  const once = inkFreedrawPath(loop, press(loop), 3, false, true);
  const repeated = inkFreedrawPath(twice, twice.map((p) => press(loop)[loop.indexOf(p)]!), 3, false, true);
  assert.equal(repeated, once);
  assert.equal(inkFreedrawPath([[5, 5], [5, 5], [5, 5]], [0.5, 0.5, 0.5], 3, true, true), inkFreedrawPath([[5, 5]], [0.5], 3, true, true));
});

test("a repeat sample a hair aside draws as one when the pen sends pairs, and stays when it is rare", () => {
  const loop: number[][] = [];
  for (let a = 0; a < 2 * Math.PI; a += 0.2) loop.push([Math.round(100 + 60 * Math.cos(a)), Math.round(100 + 40 * Math.sin(a))]);
  const press = loop.map((_, i) => 0.3 + 0.002 * i);
  const once = inkFreedrawPath(loop, press, 3, false, true);
  // Every other sample sent again half a pixel aside, as some digitizers do.
  const pairs: number[][] = [];
  const pairPress: number[] = [];
  loop.forEach((p, i) => {
    pairs.push(p);
    pairPress.push(press[i]!);
    if (i % 2 && i < loop.length - 1) {
      pairs.push([p[0]! + 0.5, p[1]!]);
      pairPress.push(press[i]!);
    }
  });
  assert.equal(inkFreedrawPath(pairs, pairPress, 3, false, true), once);
  // One such sample in the whole stroke is the pen, not pairs: it is drawn.
  const one = [...loop.slice(0, 5), [loop[4]![0]! + 0.5, loop[4]![1]!], ...loop.slice(5)];
  const onePress = [...press.slice(0, 5), press[4]!, ...press.slice(5)];
  assert.notEqual(inkFreedrawPath(one, onePress, 3, false, true), once);
});

/** How much the outer edge of a circle about (50, 50) zig-zags from point to point, the end caps left out. */
function edgeRoughness(d: string): number {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const edge: number[][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const angle = Math.atan2(nums[i + 1]! - 50, nums[i]! - 50);
    const r = Math.hypot(nums[i]! - 50, nums[i + 1]! - 50);
    if (r > 40 && Math.abs(angle) > 0.5) edge.push([angle, r]);
  }
  edge.sort((p, q) => p[0]! - q[0]!);
  let sum = 0;
  for (let i = 1; i + 1 < edge.length; i++) sum += (edge[i]![1]! - (edge[i - 1]![1]! + edge[i + 1]![1]!) / 2) ** 2;
  return Math.sqrt(sum / (edge.length - 2));
}

test("a pen's noisy pressure does not make the width wobble", () => {
  // A true circle drawn slowly, each sample's pressure off by up to 0.2 like a
  // real digitizer's, against the same circle at steady pressure.
  for (const step of [1, 4]) {
    for (const width of [4, 20]) {
      let seed = 7;
      const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.4;
      const n = Math.round((2 * Math.PI * 40) / step);
      const pts = Array.from({ length: n + 1 }, (_, i) => {
        const a = (i / n) * 2 * Math.PI;
        return [50 + 40 * Math.cos(a), 50 + 40 * Math.sin(a)];
      });
      const steady = edgeRoughness(inkFreedrawPath(pts, pts.map(() => 0.55), width, false, true));
      const noisy = edgeRoughness(inkFreedrawPath(pts, pts.map(() => 0.55 + noise()), width, false, true));
      assert.ok(noisy < steady * 1.3 + 0.01, `step ${step}, width ${width}: roughness ${noisy} vs ${steady} steady`);
    }
  }
});

/** The outer edge's spread in distance from (0, 0), the end caps left out: 0 for a true circle. */
function edgeSpread(d: string, radius: number): number {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const radii: number[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const r = Math.hypot(nums[i]!, nums[i + 1]!);
    if (r > radius && Math.abs(Math.atan2(nums[i + 1]!, nums[i]!)) > 0.4) radii.push(r);
  }
  const mean = radii.reduce((a, b) => a + b, 0) / radii.length;
  return Math.sqrt(radii.reduce((a, r) => a + (r - mean) ** 2, 0) / radii.length);
}

test("a slow pen's position jitter does not make the line wobble", () => {
  // A 30 px circle written slowly: samples 0.7 px apart, each off by a
  // digitizer's 0.4 px (Gaussian). Every sample turns sharply, and none of
  // that is a corner to keep.
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const radius = 30 * SCREEN_PX;
  const n = Math.round((2 * Math.PI * radius) / (0.7 * SCREEN_PX));
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [radius * Math.cos(a) + 0.4 * SCREEN_PX * gauss(), radius * Math.sin(a) + 0.4 * SCREEN_PX * gauss()];
  });
  const spread = edgeSpread(inkFreedrawPath(pts, pts.map(() => 0.6), 5, false, true), radius);
  assert.ok(spread < 0.6, `edge spread ${spread}`);
});

test("smoothing keeps a small handwritten loop its size", () => {
  // A cursive e's loop, 1.2 mm across, written slowly after a lead-in line.
  const r = 12;
  const pts: number[][] = [];
  for (let i = -20; i < 0; i++) pts.push([i * 0.7 * SCREEN_PX, r]);
  const n = Math.round((2 * Math.PI * r) / (0.7 * SCREEN_PX)) * 2;
  for (let i = 0; i <= n; i++) pts.push([r * Math.sin((i / n) * 4 * Math.PI), r * Math.cos((i / n) * 4 * Math.PI)]);
  const nums = inkFreedrawPath(pts, pts.map(() => 0.6), 5, false, true).match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const bottom = -Math.min(...nums.filter((_, i) => i % 2 === 1));
  // Unsmoothed, the outline's bottom is r plus half the line, about 15.3.
  assert.ok(bottom > 14, `loop bottom ${bottom}`);
});

test("view detail is 1 up to true size, then rises in quarter-octave steps, capped at 8", () => {
  const trueSize = 96 / 254;
  assert.equal(zoomDetail(0), 1);
  assert.equal(zoomDetail(Number.NaN), 1);
  assert.equal(zoomDetail(trueSize * 0.5), 1);
  assert.equal(zoomDetail(trueSize), 1);
  assert.equal(zoomDetail(trueSize * 1.15), 1);
  assert.equal(zoomDetail(trueSize * 1.3), 2 ** 0.25);
  assert.equal(zoomDetail(trueSize * 1.5), Math.SQRT2);
  assert.equal(zoomDetail(trueSize * 2), 2);
  assert.equal(zoomDetail(trueSize * 2.3), 2);
  assert.equal(zoomDetail(trueSize * 100), 8);
  // Never more than a quarter octave short of the zoom, so spans hold in screen px.
  for (let z = 1; z <= 8; z += 0.05) {
    const detail = zoomDetail(trueSize * z);
    assert.ok(detail <= z + 1e-9 && detail > z / 2 ** 0.25 - 1e-9, `zoom ${z}: detail ${detail}`);
  }
});

test("a zoomed shape is reused per detail step and keyed apart from the base", () => {
  const trueSize = 96 / 254;
  assert.equal(zoomedShape(undefined, trueSize), undefined);
  assert.equal(zoomedShape(DEFAULT_FREEDRAW_SHAPE, trueSize), DEFAULT_FREEDRAW_SHAPE);
  const two = zoomedShape(undefined, trueSize * 2)!;
  assert.equal(two.detail, 2);
  assert.equal(zoomedShape(undefined, trueSize * 2.3), two);
  assert.notEqual(freedrawShapeKey(two), freedrawShapeKey(DEFAULT_FREEDRAW_SHAPE));
});

test("zoomed in, samples a unit or two apart are kept, not merged", () => {
  // A small hook of samples 1.5 units apart: at true size they merge, at 4x they draw.
  const pts = [[0, 0], [10, 0], [11.5, 0], [11.5, 1.5], [10, 1.5], [0, 1.5]];
  const path = (detail: number) => inkFreedrawPath(pts, pts.map(() => 0.5), 1, true, true, { ...DEFAULT_FREEDRAW_SHAPE, detail });
  assert.notEqual(path(4), path(1));
  assert.equal(path(1), inkFreedrawPath(pts, pts.map(() => 0.5), 1, true, true));
});
