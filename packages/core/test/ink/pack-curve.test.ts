import { test } from "node:test";
import assert from "node:assert/strict";

import { INK_PACK_TOLERANCE, type LiveInkStrokePacker, type PackedInkStroke } from "../../src/index.js";
import { rust } from "../../src/shared/rust.js";

/** What a live packer holds so far, as plain arrays. */
function packedOf(packer: LiveInkStrokePacker): PackedInkStroke {
  return { points: Array.from(packer.points()), pressures: Array.from(packer.pressures()) };
}

/** Cursive loops of radius `r` drifting right, sampled every `step` units of arc. */
function loops(r: number, step: number): number[] {
  const points: number[] = [];
  let run = step;
  let px = 0;
  let py = 0;
  for (let t = 0; t <= 4 * Math.PI; t += 0.0005) {
    const qx = 1000 + 0.4 * r * t + r * Math.sin(t);
    const qy = 1000 + 1.6 * r * Math.cos(t);
    run += Math.hypot(qx - px, qy - py);
    px = qx;
    py = qy;
    if (run >= step) {
      points.push(qx, qy);
      run = 0;
    }
  }
  return points;
}

test("the curve through a packed stroke passes near its samples", () => {
  const raw = loops(8, 6);
  const packed = rust().packInkStroke(raw).points;
  const n = packed.length / 2;
  const xs = Float64Array.from({ length: n }, (_, i) => packed[2 * i]!);
  const ys = Float64Array.from({ length: n }, (_, i) => packed[2 * i + 1]!);
  const start = rust().inkCurveAt(xs, ys, 0, 0);
  assert.ok(Math.hypot(start.x - raw[0]!, start.y - raw[1]!) <= INK_PACK_TOLERANCE);
  const end = rust().inkCurveAt(xs, ys, n - 2, 1);
  assert.ok(Math.hypot(end.x - raw.at(-2)!, end.y - raw.at(-1)!) <= INK_PACK_TOLERANCE);
});

test("packing as the pen writes gives the same stroke as packing it whole", () => {
  const raw = loops(5, 3);
  const pressures = Array.from({ length: raw.length / 2 }, (_, i) => 120 + (i % 50));
  const packer = rust().createInkStrokePacker();
  for (let i = 0; i < raw.length / 2; i += 1) packer.push(raw[2 * i]!, raw[2 * i + 1]!, pressures[i]);
  assert.deepEqual(packedOf(packer), rust().packInkStroke(raw, pressures));
});

test("a live packer skips non-numbers and clamps pressure", () => {
  const packer = rust().createInkStrokePacker();
  assert.deepEqual(packedOf(packer), { points: [], pressures: [] });
  packer.push(0, 0, 300);
  packer.push(Number.NaN, 5, 128);
  packer.push(30, 0, 128);
  assert.deepEqual(packedOf(packer), { points: [0, 0, 30, 0], pressures: [255, 128] });
});

test("a straight line is its two ends, and maxPoints caps the stroke", () => {
  const raw: number[] = [];
  for (let i = 0; i <= 100; i += 1) raw.push(10 + i * 3, 40);
  assert.deepEqual(rust().packInkStroke(raw).points, [10, 40, 310, 40]);

  const zig: number[] = [];
  for (let i = 0; i < 2_000; i += 1) zig.push(i, i % 2 === 0 ? 0 : 40);
  const capped = rust().packInkStroke(zig, [], { maxPoints: 200 });
  assert.ok(capped.points.length / 2 <= 200);
  assert.deepEqual(capped.points.slice(-2), zig.slice(-2));
});
