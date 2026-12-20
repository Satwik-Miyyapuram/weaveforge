import { test } from "node:test";
import assert from "node:assert/strict";
import { HIGHLIGHTER_MIN_WIDTH, INK_DEFAULT_WIDTH, INK_MAX_POINTS, INK_NIB_WIDTHS_PT } from "../../src/reader/parts.js";
import { INK_PEN_WIDTH } from "../../src/ink/parts.js";
import { rust } from "../../src/shared/rust.js";

// Boundary smoke checks; the stroke edge cases live in the wf-core ink tests.

/** A hand-drawn-ish stroke: a sine wave sampled far denser than its shape needs. */
function denseStroke(samples: number): number[] {
  const path: number[] = [];
  for (let i = 0; i < samples; i++) path.push((i / samples) * 300, 400 + Math.sin(i / 9) * 6);
  return path;
}

test("capture: jitter filter, simplify, quantize, compact under the cap", () => {
  assert.equal(rust().shouldAppendInkPoint([10, 10], 10.1, 10.1), false);
  assert.equal(rust().shouldAppendInkPoint([10, 10], 12, 10), true);
  assert.deepEqual(rust().simplifyInkPath([0, 100, 50, 100, 100, 100]), [0, 100, 100, 100]);
  assert.deepEqual(rust().quantizeInkPath([1.234567, 8.7654321]), [1.23, 8.77]);

  const raw = denseStroke(800);
  const compact = rust().compactInkPath(raw);
  assert.ok(rust().inkPathJsonSize(compact) < rust().inkPathJsonSize(raw) / 10);
  const scribble: number[] = [];
  for (let i = 0; i < 20_000; i++) scribble.push(i * 0.5, 300 + (i % 2 === 0 ? 40 : -40));
  assert.ok(rust().compactInkPath(scribble).length / 2 <= INK_MAX_POINTS);
  assert.deepEqual(rust().compactInkPath([1, 2, Number.POSITIVE_INFINITY, 4]), []);
});

test("widths: pressure, clamp, nib conversion, highlighter", () => {
  assert.equal(rust().inkWidthForPressure(0.5), INK_DEFAULT_WIDTH, "0.5 is the mouse default");
  assert.ok(rust().inkWidthForPressure(1) > INK_DEFAULT_WIDTH);
  assert.equal(rust().clampInkWidth(1_000), 24);
  for (const nib of INK_NIB_WIDTHS_PT) assert.equal(rust().clampInkWidth(nib), nib, `${nib} pt must survive the clamp`);
  assert.equal(rust().inkNoteWidthToPdfPoints(INK_PEN_WIDTH), 0.85);
  assert.equal(rust().meanPressure([0, 0, 0]), undefined);
  assert.equal(rust().isHighlighterInk(HIGHLIGHTER_MIN_WIDTH), true);
});

test("canJoinInkGroup merges strokes of one mark and splits everything else", () => {
  const group = { pageIndex: 3, color: "#ffd400", width: 2, pathCount: 2, lastAt: 1_000 };
  const next = { pageIndex: 3, color: "#ffd400", width: 2, at: 1_500 };
  assert.equal(rust().canJoinInkGroup(group, next), true);
  assert.equal(rust().canJoinInkGroup(group, { ...next, at: 9_000 }), false, "idle gap splits");
  assert.equal(rust().canJoinInkGroup({ ...group, pathCount: 64 }, next), false, "a full annotation must not grow without bound");
});

test("paths: hit test follows the stroke, translate and bounds", () => {
  // An L: the top-right corner is inside the bounding box but nowhere near any ink.
  const paths = [[0, 100, 0, 0, 100, 0]];
  assert.equal(rust().inkPathsHitTest(paths, 0, 50, 3), true);
  assert.equal(rust().inkPathsHitTest(paths, 100, 100, 3), false, "empty corner must not erase");
  assert.deepEqual(rust().translateInkPaths([[0, 0, 10, 10]], 1.006, -2), [[1.01, -2, 11.01, 8]]);
  assert.deepEqual(rust().inkPathsBounds([[0, 0, 5, 5], [-3, 2, 1, 9]]), [-3, 0, 5, 9]);
  assert.equal(rust().inkPathsBounds([]), null);
});
